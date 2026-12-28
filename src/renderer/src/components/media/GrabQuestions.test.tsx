// Every question on the grab path (which languages, already have it, VPN warning, only-the-missing, unsure format,
// nothing exact, no subtitles) goes away the instant it is answered, while the answer is still on its way; the button
// shows the work, and pressing again does nothing. No network: main is a fake whose second answer is held back by hand.
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { defaultSettings, type AutoLanguages, type ConfirmCopy, type GrabOutcome, type GrabTarget } from '@shared/types'
import { fakeMain, movieHit, renderScreens, showHit } from '../../test/harness'

const queued: GrabOutcome = { status: 'queued', title: 'Dune: Part Two', downloadIds: [1] }
const AUTO = 'Auto: download the best copy'
const copy = { qualityLabel: '1080p', sizeBytes: 1.6e9, trust: 'popular', trustPips: 2, codec: null, guessedCodec: null, languages: ['en'], languageGuess: null, site: 'YTS' } satisfies ConfirmCopy

/** First call asks `question`; the call that answers it waits until `release` is called. `languages`: the languages window's start. */
async function setup(tab: 'movies' | 'tv', question: GrabOutcome, answered: (p: Record<string, unknown>) => boolean, languages?: AutoLanguages) {
  let release: (o: GrabOutcome) => void = () => undefined
  const target: GrabTarget = tab === 'movies' ? { kind: 'movie', tmdbId: 2 } : { kind: 'show', tmdbId: 10 }
  const main = fakeMain({
    ...(languages ? { 'grab.languages': () => languages } : {}),
    'movies.search': () => [movieHit({ tmdbId: 2, title: 'Dune: Part Two', year: '2024' })],
    'tv.search': () => [showHit({ tmdbId: 10, title: 'The Bear' })],
    'settings.update': () => defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' }),
    'grab.auto': (p) => (answered(p as Record<string, unknown>) ? new Promise<GrabOutcome>((r) => (release = r)) : question)
  })
  renderScreens(tab)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'x' } })
  fireEvent.click(screen.getByRole('button', { name: /^Search$/ }))
  fireEvent.click(await screen.findByRole('button', { name: AUTO }))
  return { main, target, release: (o: GrabOutcome) => act(() => release(o)) }
}

/** After the answer: question gone, a busy button instead of Auto, and a second press sends nothing. */
async function expectClosedAndBusy(main: ReturnType<typeof fakeMain>, answers: number) {
  await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.queryByText(/get it again\?/)).toBeNull()
  const card = screen.getByRole('article')
  const busy = within(card).getByRole('button', { name: 'Working on it…' })
  expect(within(card).queryByRole('button', { name: AUTO })).toBeNull()
  fireEvent.click(busy)
  fireEvent.click(busy)
  expect(main.payloads('grab.auto')).toHaveLength(1 + answers)
}

describe('a question closes the moment it is answered, before the download is queued', () => {
  it('already have it: Yes', async () => {
    const again: GrabOutcome = { status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'again' } }
    const { main, release } = await setup('movies', again, (p) => p.choice === 'again')
    fireEvent.click(await screen.findByRole('button', { name: 'Yes, get it again' }))
    await expectClosedAndBusy(main, 1)
    release(queued)
    await screen.findByText('Added “Dune: Part Two”, best copy.')
  })

  it('already have it: Yes cannot be pressed twice', async () => {
    const again: GrabOutcome = { status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'again' } }
    const { main } = await setup('movies', again, (p) => p.choice === 'again')
    const yes = await screen.findByRole('button', { name: 'Yes, get it again' })
    fireEvent.click(yes)
    fireEvent.click(yes)
    await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(2))
    expect(screen.queryByRole('button', { name: 'Yes, get it again' })).toBeNull()
  })

  it('already have it: No', async () => {
    const again: GrabOutcome = { status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'again' } }
    const { main } = await setup('movies', again, () => false)
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))
    await screen.findByText('Okay, nothing added.')
    expect(screen.queryByRole('button', { name: 'Yes, get it again' })).toBeNull()
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('VPN warning: Continue anyway', async () => {
    const vpn: GrabOutcome = { status: 'needsVpnConfirm', title: 'Dune: Part Two' }
    const { main } = await setup('movies', vpn, (p) => p.vpnAccepted === true)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Continue anyway' }))
    await expectClosedAndBusy(main, 1)
  })

  it('only the missing / all again: either answer', async () => {
    const partly: GrabOutcome = { status: 'needsChoice', title: 'The Bear', prompt: { kind: 'partly', have: 9, total: 46, unit: 'episodes' } }
    const { main } = await setup('tv', partly, (p) => p.choice === 'missing')
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Only the missing/ }))
    await expectClosedAndBusy(main, 1)
  })

  it('unsure format: take a copy', async () => {
    const sure = { ...copy, sizeBytes: 2e9, codec: 'h264' } satisfies ConfirmCopy
    const ask: GrabOutcome = { status: 'needsConfirm', title: 'Dune: Part Two', unsure: { ...copy, guessedCodec: { codec: 'hevc', confidence: 'high' } }, confirmed: sure, more: 0 }
    const { main } = await setup('movies', ask, (p) => p.format === 'best')
    fireEvent.click(await screen.findByRole('button', { name: 'Take the best copy' }))
    await expectClosedAndBusy(main, 1)
  })

  it('music with a guessed format: says it is not confirmed, with no quality and nothing to remember', async () => {
    const unsure = { ...copy, qualityLabel: '', codec: null, guessedCodec: null, guessedMusic: 'mp3_320' } satisfies ConfirmCopy
    const { main } = await setup('movies', { status: 'needsConfirm', title: 'Papaoutai', unsure, confirmed: null, more: 0 }, (p) => p.format === 'best')
    const dialog = await screen.findByRole('dialog', { name: 'Papaoutai: take this copy?' })
    expect(within(dialog).getByText('Probably MP3 320, not confirmed.')).toBeTruthy()
    expect(within(dialog).queryByText('Quality')).toBeNull()
    expect(within(dialog).queryByRole('checkbox')).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Take this copy' }))
    await expectClosedAndBusy(main, 1)
  })

  // SPEC › Quality for Auto › When several versions exist (#218).
  const versions: GrabOutcome = {
    status: 'needsVersion',
    title: 'Dune: Part Two',
    versions: [
      { version: 'standard', copies: 3, quality: '4K HDR' },
      { version: 'extended', copies: 1, quality: '1080p' }
    ]
  }

  it('several versions: lists each one found with its copies and quality; picking one searches that version', async () => {
    const { main, target, release } = await setup('movies', versions, (p) => p.version === 'extended')
    const dialog = await screen.findByRole('dialog', { name: 'Several versions of “Dune: Part Two” exist' })
    expect(within(dialog).getByText('Which one do you want to search for?')).toBeTruthy()
    expect(within(dialog).getByRole('button', { name: /Standard \(theatrical\).*3 copies · up to 4K HDR/ })).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /Extended.*1 copy · up to 1080p/ }))
    await expectClosedAndBusy(main, 1)
    expect(main.payloads('grab.auto')[1]).toMatchObject({ target, version: 'extended' })
    release(queued)
    await screen.findByText('Added “Dune: Part Two”, best copy.')
  })

  it('several versions: Cancel adds nothing', async () => {
    const { main } = await setup('movies', versions, () => false)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    await screen.findByText('Okay, nothing added.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('several versions: a question after the version keeps the version in its answer', async () => {
    const ask: GrabOutcome = { status: 'needsConfirm', title: 'Dune: Part Two', unsure: { ...copy, guessedCodec: { codec: 'hevc', confidence: 'high' } }, confirmed: null, more: 0 }
    // Main asks the format question for that version's copies, then queues.
    const main = fakeMain({
      'movies.search': () => [movieHit({ tmdbId: 2, title: 'Dune: Part Two', year: '2024' })],
      'grab.auto': (p) => (p.format === 'best' ? queued : p.version ? ask : versions)
    })
    renderScreens('movies')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'x' } })
    fireEvent.click(screen.getByRole('button', { name: /^Search$/ }))
    fireEvent.click(await screen.findByRole('button', { name: AUTO }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /Extended/ }))
    fireEvent.click(await screen.findByRole('button', { name: 'Take the best copy' }))
    await screen.findByText('Added “Dune: Part Two”, best copy.')
    expect(main.payloads('grab.auto').at(-1)).toMatchObject({ version: 'extended', format: 'best' })
  })
})

describe('languages around Auto', () => {
  const english = { audio: [{ lang: 'en', need: 'must' }], playsFirst: 'en', subtitles: [] } satisfies AutoLanguages['mine']
  const bear: AutoLanguages = {
    ask: true,
    title: 'The Bear',
    originalLanguage: 'en',
    mine: english,
    previous: { languages: { audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'must' }], playsFirst: 'fr', subtitles: [] }, season: 1 }
  }
  const dune: AutoLanguages = { ask: false, title: 'Dune: Part Two', originalLanguage: 'en', mine: english, previous: null }

  it('asks which languages first, starting from what season 1 had; Search sends the languages shown', async () => {
    const { main } = await setup('tv', queued, () => true, bear)
    const dialog = await screen.findByRole('dialog', { name: 'Which languages for The Bear?' })
    expect(main.payloads('grab.auto')).toHaveLength(0)
    within(dialog).getByText('Made in English.')
    within(dialog).getByText('Season 1 was downloaded with English and Français, Français playing first. Your settings say English.')
    expect(within(dialog).getByRole('button', { name: 'Same as season 1' }).getAttribute('aria-pressed')).toBe('true')
    fireEvent.click(within(dialog).getByRole('button', { name: 'My settings' }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toEqual([{ target: { kind: 'show', tmdbId: 10 }, languages: english }]))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('with the window turned off in Settings, Auto searches the saved languages at once', async () => {
    const { main } = await setup('movies', queued, () => false, dune)
    await screen.findByText('Added “Dune: Part Two”, best copy.')
    expect(main.payloads('grab.auto')).toEqual([{ target: { kind: 'movie', tmdbId: 2 } }])
  })

  it('Original version and the film’s own language listed apart show as one row, sent as one must-have', async () => {
    const frenchFilm: AutoLanguages = {
      ask: true,
      title: 'Dune: Part Two',
      originalLanguage: 'fr',
      mine: { audio: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], playsFirst: 'original', subtitles: [] },
      previous: null
    }
    const { main } = await setup('movies', queued, () => true, frenchFilm)
    const dialog = await screen.findByRole('dialog', { name: 'Which languages for Dune: Part Two?' })
    expect(within(within(dialog).getByRole('list', { name: 'Spoken languages to look for' })).getAllByRole('listitem')).toHaveLength(1)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Search' }))
    await waitFor(() =>
      expect(main.payloads('grab.auto')).toEqual([{ target: { kind: 'movie', tmdbId: 2 }, languages: { audio: [{ lang: 'fr', need: 'must' }], playsFirst: 'fr', subtitles: [] } }])
    )
  })

  const unlikely: GrabOutcome = {
    status: 'unlikelyLanguages',
    title: 'Dune: Part Two',
    warning: { reason: 'many', languages: ['es', 'de'], keep: ['en', 'fr'], suggestion: { ...english, audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'must' }, { lang: 'es', need: 'nice' }, { lang: 'de', need: 'nice' }] } }
  }

  it('a search that will probably find nothing: one click searches with the suggestion', async () => {
    const { main } = await setup('movies', unlikely, (p) => p.anyway === true, dune)
    const dialog = await screen.findByRole('dialog', { name: 'This search will probably find nothing' })
    within(dialog).getByText('Suggestion: keep English and Français as must have, and make Deutsch and Español nice to have. babidiboo still picks a copy with them when one exists.')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Use the suggestion and search' }))
    await expectClosedAndBusy(main, 1)
    expect(main.payloads('grab.auto')[1]).toMatchObject({ languages: unlikely.status === 'unlikelyLanguages' ? unlikely.warning.suggestion : null, anyway: true })
  })

  it('a search that will probably find nothing: Back opens the languages window, nothing is searched', async () => {
    const { main } = await setup('movies', unlikely, () => false, dune)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'This search will probably find nothing' })).getByRole('button', { name: 'Back' }))
    await screen.findByRole('dialog', { name: 'Which languages for Dune: Part Two?' })
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  const closest: GrabOutcome = {
    status: 'needsClosest',
    title: 'Dune: Part Two',
    musts: ['en', 'fr'],
    copies: [
      { id: 'c1', copy, missing: ['fr'], left: 0 },
      { id: 'c2', copy: { ...copy, languages: null, languageGuess: [{ lang: 'fr', chance: 0.8, reasons: ['site'] }], site: 'YggTorrent' }, missing: ['en'], left: 0 }
    ]
  }

  it('nothing exact: the closest copies say what they lack, and picking one takes it', async () => {
    const { main } = await setup('movies', closest, (p) => p.take === 'c1', dune)
    const dialog = await screen.findByRole('dialog', { name: 'Nothing has exactly what you asked for' })
    within(dialog).getByText('Dune: Part Two · you asked for English and Français, must have.')
    within(dialog).getByText('No Français voices')
    within(dialog).getByText('No English voices')
    within(dialog).getByText('Not stated, in 1080p')
    within(dialog).getByText('probably Français · YggTorrent is a site in Français')
    fireEvent.click(within(dialog).getByRole('button', { name: /^English, in 1080p/ }))
    await expectClosedAndBusy(main, 1)
  })

  const closestPlan = {
    copies: 5,
    bytes: 7e9,
    unsized: 0,
    episodeBytes: { min: 1e9, max: 2.5e9 },
    left: 2,
    qualities: ['1080p'],
    spoken: [
      { languages: ['en'], copies: 3 },
      { languages: null, copies: 2 }
    ],
    guess: null,
    missing: [
      { language: 'fr', copies: 5 },
      { language: 'en', copies: 2 }
    ]
  }
  const oneChoice = (choice: Extract<GrabOutcome, { status: 'needsClosest' }>['copies'][number]): GrabOutcome => ({ status: 'needsClosest', title: 'The Bear', musts: ['en', 'fr'], copies: [choice] })

  /** The lines of the one choice in the closest window. */
  async function choiceLines(choice: Parameters<typeof oneChoice>[0]): Promise<(string | null)[]> {
    await setup('tv', oneChoice(choice), () => false, dune)
    const dialog = await screen.findByRole('dialog', { name: 'Nothing has exactly what you asked for' })
    return [...dialog.querySelectorAll('.sug .t > span')].map((line) => line.textContent)
  }

  it('nothing exact, several copies: the choice tells of them all', async () => {
    expect(await choiceLines({ id: 'c1', plan: closestPlan })).toEqual([
      '3 in English, 2 not stated · 1080p',
      '5 copies · about 7 GB in all',
      'From 1 GB to 2.5 GB an episode.',
      'No English voices in 2 of them',
      'No Français voices',
      '2 episodes are in none of these copies.'
    ])
  })

  it('nothing exact, several silent copies, one of unknown size: the likely language, and no full total', async () => {
    const plan = { ...closestPlan, unsized: 1, episodeBytes: null, left: 0, spoken: [{ languages: null, copies: 5 }], guess: 'en', missing: [{ language: 'fr', copies: 5 }] }
    expect(await choiceLines({ id: 'c1', plan })).toEqual(['Not stated, in 1080p', 'probably English', '5 copies · at least 7 GB in all', 'No Français voices'])
  })

  it('nothing exact, one copy with only some of the episodes: says how many are not in it', async () => {
    expect(await choiceLines({ id: 'c1', copy, missing: ['fr'], left: 1 })).toEqual(['English, in 1080p', '1.6 GB · YTS', 'No Français voices', '1 episode is not in this copy.'])
  })

  it('nothing exact: Change languages opens the languages window', async () => {
    const { main } = await setup('movies', closest, () => false, dune)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Nothing has exactly what you asked for' })).getByRole('button', { name: 'Change languages' }))
    await screen.findByRole('dialog', { name: 'Which languages for Dune: Part Two?' })
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('no subtitles: Get it without them takes that copy', async () => {
    const lacking: GrabOutcome = { status: 'needsSubtitles', title: 'Dune: Part Two', id: 's1', copy, missing: ['fr'] }
    const { main } = await setup('movies', lacking, (p) => p.take === 's1', dune)
    const dialog = await screen.findByRole('dialog', { name: 'This copy has no Français subtitles' })
    fireEvent.click(within(dialog).getByRole('button', { name: 'Get it without them' }))
    await expectClosedAndBusy(main, 1)
  })

  it('no subtitles: See other copies opens the list for the languages this search asked', async () => {
    const lacking: GrabOutcome = { status: 'needsSubtitles', title: 'The Bear', id: 's1', copy, missing: ['fr'] }
    const { main, target } = await setup('tv', lacking, () => false, bear)
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Which languages for The Bear?' })).getByRole('button', { name: 'Search' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'This copy has no Français subtitles' })).getByRole('button', { name: 'See other copies' }))
    await waitFor(() => expect(main.payloads('releases.list')).toEqual([{ target, languages: bear.previous!.languages }]))
  })
})

describe('only copies outside the resolution and size limits', () => {
  const outside: GrabOutcome = {
    status: 'needsNearMiss',
    title: 'The Bear',
    id: 'o1',
    copy: { ...copy, qualityLabel: 'Unknown', sizeBytes: 123.29e9 },
    outside: { resolution: 'unstated', wanted: '1080p', tooBig: false, episodeBytes: 467e6, formatUnstated: false },
    left: 3,
    waiting: ['EZTV']
  }

  it('says what the copy is and which limit it misses; Download takes it', async () => {
    const { main, target } = await setup('tv', outside, (p) => p.take === 'o1')
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('It does not say how sharp its picture is; your settings ask for 1080p. About 467 MB an episode. 3 episodes are not in this copy.')
    expect(dialog.textContent).toContain('EZTV is still waiting for the human check')
    expect(dialog.textContent).not.toContain('Unknown')
    fireEvent.click(within(dialog).getByRole('button', { name: /^Download/ }))
    await expectClosedAndBusy(main, 1)
    expect(main.payloads('grab.auto')[1]).toEqual({ target, take: 'o1' })
  })

  const plan = {
    copies: 16,
    bytes: 24.2e9,
    unsized: 0,
    wanted: '1080p' as const,
    pictures: [
      { resolution: '1080p', copies: 1 },
      { resolution: '720p', copies: 12 },
      { resolution: null, copies: 3 }
    ],
    episodeBytes: { min: 467e6, max: 10.8e9 },
    tooBig: 1,
    formatUnstated: 3,
    left: 2
  }
  const several = (over: Partial<Omit<typeof plan, 'episodeBytes'>> & { episodeBytes?: null }): GrabOutcome => ({ status: 'needsNearMiss', title: 'The Bear', id: 'o1', plan: { ...plan, ...over }, waiting: [] })

  it('several copies: the question and Download tell of them all', async () => {
    await setup('tv', several({}), () => false)
    const dialog = await screen.findByRole('dialog', { name: 'Download these 16 copies of “The Bear”?' })
    expect(dialog.textContent).toContain(
      'Picture quality: 1 in 1080p, 12 in 720p, 3 not stated; your settings ask for 1080p. From 467 MB to 10.8 GB an episode. 1 of them takes more space than usual. ' +
        '3 of them do not say which video format they use, so they may not play on every device. 2 episodes are in none of these copies.'
    )
    within(dialog).getByText('16 copies · about 24.2 GB in all')
  })

  it.each([
    ['one', 1, '16 copies · at least 24.2 GB in all'],
    ['all', 16, '16 copies · size not stated']
  ])('several copies, %s of unknown size: Download does not claim a full total', async (_which, unsized, sub) => {
    await setup('tv', several({ unsized, episodeBytes: null }), () => false)
    const dialog = await screen.findByRole('dialog')
    within(dialog).getByText(sub)
    expect(dialog.textContent).not.toContain('an episode')
  })

  it('Not now ends the request like no match, and nothing is asked or searched again', async () => {
    const { main } = await setup('tv', outside, () => false)
    fireEvent.click(await screen.findByRole('button', { name: 'Not now' }))
    await screen.findByText('No good match, try Interactive')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })
})
