import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import { defaultSettings, type ConfirmCopy, type GrabOutcome, type MovieDetails } from '@shared/types'
import { fakeMain, findDialog, movieHit, renderScreens } from '../../test/harness'

const dune = movieHit({ tmdbId: 1, title: 'Dune', year: '2021', mark: 'downloaded' })
const part2 = movieHit({ tmdbId: 2, title: 'Dune: Part Two', year: '2024', tagline: '' })
const part3 = movieHit({ tmdbId: 3, title: 'Dune: Part Three', year: '2026', notOut: true, releaseDate: '2026-12-15' })

async function search(text: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
}
function findCard(title: string): HTMLElement {
  const found = screen.getAllByRole('article').find((a) => within(a).queryByRole('button', { name: new RegExp(`^${title}`) }))
  if (!found) throw new Error(`no card for ${title}`)
  return found
}

describe('movies search', () => {
  it('searches only when asked, trimmed, and lists a card per result with marks and the two actions', async () => {
    const main = fakeMain({ 'movies.search': () => [dune, part2, part3] })
    renderScreens('movies')
    expect(main.calls).toHaveLength(0)

    await search('  dune ')
    await screen.findByText('Dune: Part Two')

    expect(main.payloads('movies.search')).toEqual([{ query: 'dune' }])
    expect(within(findCard('Dune')).getByText('Downloaded')).toBeTruthy()
    expect(within(findCard('Dune: Part Two')).queryByText('Downloaded')).toBeNull()

    const buttons = within(findCard('Dune: Part Two')).getAllByRole('button')
    expect(buttons.map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Open Dune: Part Two',
      expect.stringContaining('Dune: Part Two'),
      'Auto: download the best copy',
      'Interactive: choose a copy yourself'
    ])
  })

  it('does not search for an empty box', async () => {
    const main = fakeMain({ 'movies.search': () => [] })
    renderScreens('movies')
    await search('   ')
    expect(main.calls).toHaveLength(0)
  })

  it('marks a movie that is not out yet and greys both of its actions', async () => {
    fakeMain({ 'movies.search': () => [part3] })
    renderScreens('movies')
    await search('dune')
    const c = await screen.findByRole('article')
    expect(within(c).getByText('Not out yet')).toBeTruthy()
    expect((within(c).getByRole('button', { name: /^Auto/ }) as HTMLButtonElement).disabled).toBe(true)
    expect((within(c).getByRole('button', { name: /^Interactive/ }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('says so when nothing is found, and keeps the failure sentence plain when the network is down', async () => {
    let fail = true
    fakeMain({
      'movies.search': () => {
        if (fail) throw new AppError('NETWORK', 'offline')
        return []
      }
    })
    renderScreens('movies')
    await search('zzz')
    await screen.findByText('I could not reach the internet. Check your connection and try again.')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByText('Nothing found for “zzz”.')
  })

  it('shows only the newest search when answers arrive out of order', async () => {
    const pending: Record<string, (hits: ReturnType<typeof movieHit>[]) => void> = {}
    fakeMain({ 'movies.search': ({ query }) => new Promise((resolve) => (pending[query] = resolve)) })
    renderScreens('movies')
    await search('old')
    await waitFor(() => expect(pending.old).toBeTruthy())
    await search('new')
    await waitFor(() => expect(pending.new).toBeTruthy())
    pending.new!([movieHit({ title: 'Fresh' })])
    await screen.findByText('Fresh')
    pending.old!([movieHit({ tmdbId: 9, title: 'Stale' })])
    await new Promise((r) => setTimeout(r))
    expect(screen.queryByText('Stale')).toBeNull()
  })

  it('keeps the results when going into a movie and back', async () => {
    const details: MovieDetails = { ...part2, genres: [], overview: '', runtimeMin: 166, originalLanguage: null, director: [], cast: [], collection: null }
    fakeMain({ 'movies.search': () => [part2], 'movies.details': () => details })
    renderScreens('movies')
    await search('dune')
    fireEvent.click(await screen.findByRole('button', { name: 'Open Dune: Part Two' }))
    await screen.findByRole('heading', { name: 'Dune: Part Two' })
    fireEvent.click(screen.getByRole('button', { name: /Back to movie results/ }))
    await screen.findByRole('article')
    expect((screen.getByRole('combobox') as HTMLInputElement).value).toBe('dune')
  })
})

describe('Auto outcomes', () => {
  async function open(outcomes: (choice?: string) => GrabOutcome) {
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': ({ choice }) => outcomes(choice),
      'releases.list': () => ({ target: { kind: 'movie', tmdbId: 2 }, title: 'Dune: Part Two', rows: [], bestId: null, waiting: [], sites: [], filters: null })
    })
    renderScreens('movies')
    await search('dune')
    await screen.findByRole('article')
    const auto = () => fireEvent.click(screen.getByRole('button', { name: 'Auto: download the best copy' }))
    return { main, auto }
  }

  it('queued: says what was added and offers to see Downloads', async () => {
    const { main, auto } = await open(() => ({ status: 'queued', title: 'Dune: Part Two (2024)', downloadIds: [5] }))
    auto()
    await screen.findByText('Added “Dune: Part Two (2024)”, best copy.')
    expect(main.payloads('grab.auto')).toEqual([{ target: { kind: 'movie', tmdbId: 2 } }])
    fireEvent.click(screen.getByRole('button', { name: 'See Downloads' }))
    expect(screen.getByTestId('place').textContent).toBe('downloads|downloads')
  })

  it('already queued', async () => {
    const { auto } = await open(() => ({ status: 'alreadyQueued', title: 'Dune: Part Two' }))
    auto()
    await screen.findByText('“Dune: Part Two” is already on its way.')
  })

  it('no good match: says so and Interactive is one click away', async () => {
    const { main, auto } = await open(() => ({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] }))
    auto()
    await screen.findByText('No good match, try Interactive')
    fireEvent.click(within(screen.getByRole('status')).getByRole('button', { name: 'Interactive' }))
    await waitFor(() => expect(screen.getByTestId('place').textContent).toBe('interactive|movies'))
    await waitFor(() => expect(main.payloads('releases.list')).toEqual([{ target: { kind: 'movie', tmdbId: 2 } }]))
  })

  it('not out: names the date in the app language', async () => {
    const { auto } = await open(() => ({ status: 'notOut', title: 'Dune: Part Three', releaseDate: '2026-12-15' }))
    auto()
    await screen.findByText('Dune: Part Three is not out yet. It comes out on 15 December 2026.')
  })

  it('already downloaded: asks, and "Yes" asks Auto again with the answer', async () => {
    const { main, auto } = await open((choice) =>
      choice === 'again'
        ? { status: 'queued', title: 'Dune: Part Two', downloadIds: [1] }
        : { status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'again' } }
    )
    auto()
    await screen.findByText('You already downloaded this — get it again?')
    expect(main.payloads('grab.auto')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Yes, get it again' }))
    await screen.findByText('Added “Dune: Part Two”, best copy.')
    expect(main.payloads('grab.auto')).toEqual([
      { target: { kind: 'movie', tmdbId: 2 } },
      { target: { kind: 'movie', tmdbId: 2 }, choice: 'again' }
    ])
  })

  describe('a direct torrent with no VPN seen', () => {
    const asks = (accepted?: boolean): GrabOutcome =>
      accepted ? { status: 'queued', title: 'Dune: Part Two', downloadIds: [1] } : { status: 'needsVpnConfirm', title: 'Dune: Part Two' }
    async function openWarned() {
      const main = fakeMain({
        'movies.search': () => [part2],
        'grab.auto': ({ vpnAccepted }) => asks(vpnAccepted),
        'settings.update': () => defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' })
      })
      renderScreens('movies')
      await search('dune')
      await screen.findByRole('article')
      fireEvent.click(screen.getByRole('button', { name: 'Auto: download the best copy' }))
      const dialog = await findDialog()
      return { main, dialog }
    }

    it('asks first; Continue anyway asks Auto again with the answer and adds it', async () => {
      const { main, dialog } = await openWarned()
      expect(within(dialog).getByText('You don’t seem to be using a VPN')).toBeTruthy()
      expect(main.payloads('grab.auto')).toHaveLength(1)
      fireEvent.click(within(dialog).getByRole('button', { name: 'Continue anyway' }))
      await screen.findByText('Added “Dune: Part Two”, best copy.')
      expect(main.payloads('grab.auto')).toEqual([
        { target: { kind: 'movie', tmdbId: 2 } },
        { target: { kind: 'movie', tmdbId: 2 }, vpnAccepted: true }
      ])
      expect(main.payloads('settings.update')).toEqual([])
    })

    it('Cancel adds nothing and does not call main again', async () => {
      const { main, dialog } = await openWarned()
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      await screen.findByText('Okay, nothing added.')
      expect(screen.queryByRole('dialog')).toBeNull()
      expect(main.payloads('grab.auto')).toHaveLength(1)
    })

    it('Escape cancels too', async () => {
      const { main } = await openWarned()
      fireEvent.keyDown(document, { key: 'Escape' })
      await screen.findByText('Okay, nothing added.')
      expect(main.payloads('grab.auto')).toHaveLength(1)
    })

    it('"Never show this" is saved as a setting before the download goes on', async () => {
      const { main, dialog } = await openWarned()
      fireEvent.click(within(dialog).getByRole('checkbox', { name: /Never show this to me again/ }))
      fireEvent.click(within(dialog).getByRole('button', { name: 'Continue anyway' }))
      await screen.findByText('Added “Dune: Part Two”, best copy.')
      expect(main.payloads('settings.update')).toEqual([{ patch: { torrent: { vpnWarning: false } } }])
    })

    it('ticking "Never" and then cancelling saves nothing', async () => {
      const { main, dialog } = await openWarned()
      fireEvent.click(within(dialog).getByRole('checkbox', { name: /Never show this to me again/ }))
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
      await screen.findByText('Okay, nothing added.')
      expect(main.payloads('settings.update')).toEqual([])
    })
  })

  it('already downloaded: "No" adds nothing and does not call main again', async () => {
    const { main, auto } = await open(() => ({ status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'again' } }))
    auto()
    fireEvent.click(await screen.findByRole('button', { name: 'No' }))
    await screen.findByText('Okay, nothing added.')
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('a failure becomes one plain sentence', async () => {
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': () => {
        throw new AppError('SERVICE_BUSY', 'x')
      }
    })
    renderScreens('movies')
    await search('dune')
    fireEvent.click(await screen.findByRole('button', { name: 'Auto: download the best copy' }))
    await screen.findByText('That service is busy right now. Try again in a few minutes.')
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('swaps both buttons for a busy mark at once, so a double click cannot queue twice', async () => {
    let release: (o: GrabOutcome) => void = () => undefined
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': () => new Promise<GrabOutcome>((resolve) => (release = resolve))
    })
    renderScreens('movies')
    await search('dune')
    const auto = await screen.findByRole('button', { name: 'Auto: download the best copy' })
    fireEvent.click(auto)
    const busy = await within(findCard('Dune: Part Two')).findByRole('button', { name: 'Working on it…' })
    expect(busy.getAttribute('aria-disabled')).toBe('true')
    expect(within(findCard('Dune: Part Two')).queryByRole('button', { name: 'Auto: download the best copy' })).toBeNull()
    expect(within(findCard('Dune: Part Two')).queryByRole('button', { name: 'Interactive: choose a copy yourself' })).toBeNull()
    fireEvent.click(busy)
    fireEvent.click(auto)
    release({ status: 'queued', title: 'Dune: Part Two', downloadIds: [1] })
    await screen.findByText('Added “Dune: Part Two”, best copy.')
    expect(main.payloads('grab.auto')).toHaveLength(1)
    cleanup()
  })

  it('a request that fails before it is queued brings the buttons back with the plain reason', async () => {
    fakeMain({
      'movies.search': () => [part2],
      'grab.auto': () => {
        throw new AppError('SERVICE_BUSY', 'x')
      }
    })
    renderScreens('movies')
    await search('dune')
    fireEvent.click(await screen.findByRole('button', { name: 'Auto: download the best copy' }))
    await screen.findByText('That service is busy right now. Try again in a few minutes.')
    const card = findCard('Dune: Part Two')
    expect(within(card).getByRole('button', { name: 'Auto: download the best copy' })).toBeTruthy()
    expect(within(card).queryByRole('button', { name: 'Working on it…' })).toBeNull()
  })
})

describe('movie details', () => {
  const series: MovieDetails = {
    ...part2,
    genres: [{ id: 878, name: 'Science Fiction' }],
    overview: 'Paul unites the Fremen.',
    runtimeMin: 166,
    originalLanguage: null,
    director: [{ id: 137427, name: 'Denis Villeneuve', role: '', photoUrl: null }],
    cast: [{ id: 1190668, name: 'Timothée Chalamet', role: 'Paul Atreides', photoUrl: 'babi-img://tmdb/w185/tc.jpg' }],
    collection: { id: 726871, name: 'Dune series', parts: [dune, part3] }
  }

  it('shows the series with the same cards, and Back names the movie you came from', async () => {
    fakeMain({
      'movies.search': () => [part2],
      'movies.details': ({ tmdbId }) => (tmdbId === 2 ? series : { ...dune, genres: [], overview: '', runtimeMin: null, originalLanguage: null, director: [], cast: [], collection: series.collection })
    })
    renderScreens('movies')
    await search('dune')
    fireEvent.click(await screen.findByRole('button', { name: 'Open Dune: Part Two' }))

    await screen.findByRole('heading', { name: 'Dune: Part Two' })
    expect(screen.getByText('2 h 46 min')).toBeTruthy()
    expect(screen.getByText('Denis Villeneuve')).toBeTruthy()
    expect(screen.getByText('Paul Atreides')).toBeTruthy()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Also in the Dune series' })).toBeTruthy()

    const notOutCard = findCard('Dune: Part Three')
    expect(within(notOutCard).getByText('Not out yet')).toBeTruthy()
    expect((within(notOutCard).getByRole('button', { name: /^Auto/ }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(within(findCard('Dune')).getByRole('button', { name: 'Open Dune' }))
    await screen.findByRole('heading', { name: 'Dune' })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dune: Part Two' }))
    await screen.findByRole('heading', { name: 'Dune: Part Two' })
  })

  it('a movie not out yet says "Comes out" with its date and greys its buttons', async () => {
    fakeMain({
      'movies.search': () => [part3],
      'movies.details': () => ({ ...part3, genres: [], overview: '', runtimeMin: null, originalLanguage: null, director: [], cast: [], collection: null })
    })
    renderScreens('movies')
    await search('dune')
    fireEvent.click(await screen.findByRole('button', { name: 'Open Dune: Part Three' }))
    await screen.findByText('Comes out')
    expect(screen.getByText('15 December 2026')).toBeTruthy()
    expect((screen.getByRole('button', { name: 'Auto' }) as HTMLButtonElement).disabled).toBe(true)
    expect((screen.getByRole('button', { name: 'Interactive' }) as HTMLButtonElement).disabled).toBe(true)
  })

  it('catches up with a finished download while the page is open', async () => {
    let mark: 'none' | 'downloaded' = 'none'
    const main = fakeMain({
      'movies.search': () => [part2],
      'movies.details': () => ({ ...part2, mark, genres: [], overview: '', runtimeMin: null, originalLanguage: null, director: [], cast: [], collection: null })
    })
    renderScreens('movies')
    await search('dune')
    fireEvent.click(await screen.findByRole('button', { name: 'Open Dune: Part Two' }))
    await screen.findByRole('heading', { name: 'Dune: Part Two' })
    expect(screen.queryByText('Downloaded')).toBeNull()
    mark = 'downloaded'
    main.emit('downloads.updated', {
      id: 1, title: 'x', media: 'movie', artwork: null, state: 'done', progress: 1, stage: null, speed: null, eta: null, giveUpAt: null, nextCopy: false, target: { kind: 'movie', tmdbId: 2 }, items: [], service: null, failure: null,
      destPath: null, createdAt: '', finishedAt: '', extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false
    })
    await screen.findByText('Downloaded')
  })
})

describe('Auto when the best copy does not state its video format', () => {
  const copy = { qualityLabel: '1080p', sizeBytes: 1.6e9, trust: 'popular', trustPips: 2, codec: null, guessedCodec: null, languages: ['en'], languageGuess: null, site: 'YTS' } satisfies ConfirmCopy
  const unsure: ConfirmCopy = { ...copy, guessedCodec: { codec: 'hevc', confidence: 'high' } }
  const confirmed: ConfirmCopy = { ...copy, sizeBytes: 2e9, codec: 'h264', site: '1337x' }
  const queued: GrabOutcome = { status: 'queued', title: 'Dune: Part Two (2024)', downloadIds: [5] }
  const target = { kind: 'movie', tmdbId: 2 }

  async function open(hasConfirmed: boolean, more = 0) {
    const main = fakeMain({
      'movies.search': () => [part2],
      'settings.update': () => defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' }),
      'grab.auto': ({ format }) =>
        format ? queued : { status: 'needsConfirm', title: 'Dune: Part Two', unsure, confirmed: hasConfirmed ? confirmed : null, more }
    })
    renderScreens('movies')
    await search('dune')
    await screen.findByRole('article')
    fireEvent.click(screen.getByRole('button', { name: 'Auto: download the best copy' }))
    return main
  }

  it('puts the two copies side by side in plain words, and queues nothing until one is taken', async () => {
    const main = await open(true)
    await screen.findByText('Dune: Part Two: which copy do you want?')
    expect(screen.getByText('Format confirmed: H.264')).toBeTruthy()
    expect(screen.getByText(/Format guessed: probably HEVC/)).toBeTruthy()
    expect(screen.getByText('1.6 GB')).toBeTruthy()
    expect(screen.getByText('2 GB')).toBeTruthy()
    const cards = screen.getAllByRole('region')
    expect(within(cards[0]!).getByText('Site').nextElementSibling?.textContent).toBe('1337x')
    expect(within(cards[1]!).getByText('Site').nextElementSibling?.textContent).toBe('YTS')
    expect(main.payloads('grab.auto')).toHaveLength(1)
    fireEvent.click(screen.getByRole('button', { name: 'Take the confirmed copy' }))
    await screen.findByText('Added “Dune: Part Two (2024)”, best copy.')
    expect(main.payloads('grab.auto')).toEqual([{ target }, { target, format: 'confirmed' }])
    expect(main.payloads('settings.update')).toEqual([])
  })

  it('taking the best copy sends format "best"', async () => {
    const main = await open(true)
    fireEvent.click(await screen.findByRole('button', { name: 'Take the best copy' }))
    await screen.findByText('Added “Dune: Part Two (2024)”, best copy.')
    expect(main.payloads('grab.auto')[1]).toEqual({ target, format: 'best' })
  })

  it('"Remember my choice" saves which side wins before it goes on', async () => {
    const main = await open(true)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Remember my choice and don’t ask again/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Take the best copy' }))
    await screen.findByText('Added “Dune: Part Two (2024)”, best copy.')
    expect(main.payloads('settings.update')).toEqual([{ patch: { quality: { unsure: 'best' } } }])
    expect(main.payloads('grab.auto')[1]).toEqual({ target, format: 'best' })
  })

  it('Cancel adds nothing and saves nothing, even with the box ticked', async () => {
    const main = await open(true)
    fireEvent.click(await screen.findByRole('checkbox', { name: /Remember my choice/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByText('Dune: Part Two: which copy do you want?')).toBeNull())
    expect(main.payloads('grab.auto')).toHaveLength(1)
    expect(main.payloads('settings.update')).toEqual([])
  })

  it('with no confirmed copy there is only the best one to take, and Escape adds nothing', async () => {
    const main = await open(false)
    await screen.findByText(/No other copy says it either/)
    expect(screen.queryByRole('button', { name: 'Take the confirmed copy' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Take the best copy' })).toBeTruthy()
    expect(screen.getAllByRole('region')).toHaveLength(1)
    expect(screen.getByText('Site').nextElementSibling?.textContent).toBe('YTS')
    fireEvent.keyDown(await findDialog(), { key: 'Escape' })
    await waitFor(() => expect(screen.queryByText('Dune: Part Two: which copy do you want?')).toBeNull())
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('says how many other episodes the answer covers', async () => {
    await open(true, 2)
    await screen.findByText('2 more episodes are in the same case. Your choice counts for them too.')
  })
})

describe('Auto when a site was waiting for its human check', () => {
  async function open(outcomes: GrabOutcome[]) {
    let n = 0
    const main = fakeMain({
      'movies.search': () => [part2],
      'grab.auto': () => outcomes[Math.min(n++, outcomes.length - 1)]!
    })
    renderScreens('movies')
    await search('dune')
    await screen.findByRole('article')
    fireEvent.click(screen.getByRole('button', { name: 'Auto: download the best copy' }))
    return main
  }
  const noMatch: GrabOutcome = { status: 'noMatch', title: 'Dune: Part Two', waiting: ['1337x'] }
  const queued: GrabOutcome = { status: 'queued', title: 'Dune: Part Two (2024)', downloadIds: [5] }
  const check = (main: ReturnType<typeof fakeMain>, state: 'shown' | 'passed' | 'failed') =>
    act(() => main.emit('cloudflare.check', { site: '1337x', state }))

  it('says which site it waits for, and runs Auto once more when the check passes', async () => {
    const main = await open([noMatch, queued])
    await screen.findByText(/1337x is waiting for the human check; once it is passed, I try again/)
    check(main, 'passed')
    await screen.findByText('Added “Dune: Part Two (2024)”, best copy.')
    expect(main.payloads('grab.auto')).toHaveLength(2)
  })

  it('after the second run finds nothing and no site waits, it ends with the plain "no good match"', async () => {
    const main = await open([noMatch, { ...noMatch, waiting: [] }])
    await screen.findByText(/waiting for the human check/)
    check(main, 'passed')
    await screen.findByText('No good match, try Interactive')
    await new Promise((r) => setTimeout(r, 20))
    expect(main.payloads('grab.auto')).toHaveLength(2)
  })

  it('falls back to the plain "no good match" when the check fails', async () => {
    const main = await open([noMatch])
    await screen.findByText(/waiting for the human check/)
    check(main, 'failed')
    await screen.findByText('No good match, try Interactive')
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('never picks again after Auto has picked: a pass changes nothing', async () => {
    const main = await open([queued])
    await screen.findByText('Added “Dune: Part Two (2024)”, best copy.')
    check(main, 'passed')
    await new Promise((r) => setTimeout(r, 20))
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })

  it('does not wait for anything when no site was left out', async () => {
    const main = await open([{ ...noMatch, waiting: [] }])
    await screen.findByText('No good match, try Interactive')
    check(main, 'passed')
    await new Promise((r) => setTimeout(r, 20))
    expect(main.payloads('grab.auto')).toHaveLength(1)
  })
})

describe('movies before any search', () => {
  it('shows picks from the latest downloads, swaps them for a search, and brings them back when the box is cleared', async () => {
    const main = fakeMain({ 'movies.recommended': () => ({ basis: 'history', items: [part2, part3] }), 'movies.search': () => [dune] })
    renderScreens('movies')
    await screen.findByRole('heading', { name: 'Recommended for you' })
    expect(screen.getByText('Picked from the movies you downloaded last.')).toBeTruthy()
    expect(findCard('Dune: Part Two')).toBeTruthy()
    expect(findCard('Dune: Part Three')).toBeTruthy()

    await search('dune')
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Recommended for you' })).toBeNull())
    expect(screen.getAllByRole('article')).toHaveLength(1)

    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: '' } })
    await screen.findByRole('heading', { name: 'Recommended for you' })
    expect(screen.getAllByRole('article')).toHaveLength(2)
    expect(main.payloads('movies.recommended').length).toBeGreaterThanOrEqual(1)
  })

  it('says the picks are what is popular when nothing was downloaded yet', async () => {
    fakeMain({ 'movies.recommended': () => ({ basis: 'popular', items: [dune] }) })
    renderScreens('movies')
    await screen.findByRole('heading', { name: 'Popular right now' })
    expect(screen.getByText('What people watch this week.')).toBeTruthy()
    expect(within(findCard('Dune')).getByText('Downloaded')).toBeTruthy()
  })

  it('says plainly when the picks could not load, and tries again', async () => {
    let fail = true
    fakeMain({
      'movies.recommended': () => {
        if (fail) throw new AppError('NETWORK', 'offline')
        return { basis: 'popular', items: [dune] }
      }
    })
    renderScreens('movies')
    await screen.findByText('I could not reach the internet. Check your connection and try again.')
    fail = false
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: 'Popular right now' })
  })
})
