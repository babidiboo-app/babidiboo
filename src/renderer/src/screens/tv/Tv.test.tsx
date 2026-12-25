import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { Episode, Season, ShowDetails } from '@shared/types'
import { fakeMain, findDialog, renderScreens, showHit } from '../../test/harness'

const ep = (number: number, over: Partial<Episode> = {}): Episode => ({
  season: 3, number, title: `Episode ${number}`, airDate: '2024-06-26', aired: true, runtimeMin: null, stillUrl: null, mark: 'none', ...over
})
const season = (number: number, over: Partial<Season> = {}): Season => ({
  number, name: `Season ${number}`, year: '2024', posterUrl: null, episodeCount: 3, airedCount: 3, mark: 'none',
  episodes: [ep(1), ep(2), ep(3)], ...over
})
const bear = showHit({ tmdbId: 10, title: 'The Bear', mark: 'partly' })
const details = (seasons: Season[]): ShowDetails => ({
  ...bear, overview: 'A chef returns home.', runtimeMin: 40, originalLanguage: null, genres: [{ id: 18, name: 'Drama' }],
  createdBy: [{ id: 1057655, name: 'Christopher Storer', role: '', photoUrl: null }],
  cast: [{ id: 206905, name: 'Jeremy Allen White', role: 'Carmy', photoUrl: null }], seasons
})

async function search(text: string) {
  fireEvent.change(screen.getByRole('combobox', { name: 'Search for a TV show' }), { target: { value: text } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
}
const row = (cls: string, name: string): HTMLElement => {
  const found = [...document.querySelectorAll<HTMLElement>(cls)].find((el) => within(el).queryByText(name))
  if (!found) throw new Error(`no ${cls} for ${name}`)
  return found
}

describe('TV search', () => {
  it('lists show cards with seasons, network and mark - and no seasons or episodes', async () => {
    const main = fakeMain({ 'tv.search': () => [bear, showHit({ tmdbId: 11, title: 'Bear Grylls', seasonCount: 1, mark: 'none' })] })
    renderScreens('tv')
    await search('bear')
    const card = (await screen.findAllByRole('article'))[0]!
    expect(main.payloads('tv.search')).toEqual([{ query: 'bear' }])
    expect(within(card).getByText('3 seasons')).toBeTruthy()
    expect(within(card).getByText('FX')).toBeTruthy()
    expect(within(card).getByText('Partly downloaded')).toBeTruthy()
    expect(within(screen.getAllByRole('article')[1]!).getByText('1 season')).toBeTruthy()
    expect(screen.queryByText('Episode 1')).toBeNull()
  })

  it('Auto on a show that is partly downloaded asks, and one click answers', async () => {
    const main = fakeMain({
      'tv.search': () => [bear],
      'grab.auto': ({ choice }) =>
        choice
          ? { status: 'queued', title: 'The Bear', downloadIds: [1, 2] }
          : { status: 'needsChoice', title: 'The Bear', prompt: { kind: 'partly', have: 24, total: 46, unit: 'episodes' } }
    })
    renderScreens('tv')
    await search('bear')
    fireEvent.click(await screen.findByRole('button', { name: 'Auto: download the best copy' }))

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('The Bear is partly downloaded')).toBeTruthy()
    expect(within(dialog).getByText(/24 of its 46 episodes/)).toBeTruthy()
    expect(within(dialog).getByText(/never look in your folders/)).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: /Only the missing 22/ }))

    await screen.findByText('Added “The Bear”, best copy.')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.payloads('grab.auto')).toEqual([
      { target: { kind: 'show', tmdbId: 10 } },
      { target: { kind: 'show', tmdbId: 10 }, choice: 'missing' }
    ])
  })

  it('"All N again" sends the all answer; Cancel and Escape send nothing', async () => {
    const main = fakeMain({
      'tv.search': () => [bear],
      'grab.auto': ({ choice }) =>
        choice
          ? { status: 'queued', title: 'The Bear', downloadIds: [1] }
          : { status: 'needsChoice', title: 'The Bear', prompt: { kind: 'partly', have: 24, total: 46, unit: 'episodes' } }
    })
    renderScreens('tv')
    await search('bear')
    const auto = await screen.findByRole('button', { name: 'Auto: download the best copy' })

    fireEvent.click(auto)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(auto)
    await findDialog()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.payloads('grab.auto')).toHaveLength(2)

    fireEvent.click(auto)
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: /All 46 again/ }))
    await screen.findByText('Added “The Bear”, best copy.')
    expect(main.payloads('grab.auto').at(-1)).toEqual({ target: { kind: 'show', tmdbId: 10 }, choice: 'all' })
  })

  it('a single missing episode reads "Only the missing one"', async () => {
    fakeMain({
      'tv.search': () => [bear],
      'grab.auto': () => ({ status: 'needsChoice', title: 'The Bear — Season 3', prompt: { kind: 'partly', have: 9, total: 10, unit: 'episodes' } })
    })
    renderScreens('tv')
    await search('bear')
    fireEvent.click(await screen.findByRole('button', { name: 'Auto: download the best copy' }))
    await screen.findByRole('button', { name: /Only the missing one/ })
  })
})

describe('show details', () => {
  const seasons = [
    season(1, { mark: 'downloaded', episodes: [ep(1, { mark: 'downloaded' }), ep(2, { mark: 'downloaded' }), ep(3, { mark: 'downloaded' })] }),
    season(3, {
      mark: 'partly',
      episodeCount: 3,
      airedCount: 2,
      episodes: [ep(1, { mark: 'downloaded' }), ep(2), ep(3, { aired: false, airDate: '2099-01-01' })]
    })
  ]

  async function openShow(handlers: Parameters<typeof fakeMain>[0] = {}) {
    const main = fakeMain({ 'tv.search': () => [bear], 'tv.details': () => details(seasons), ...handlers })
    renderScreens('tv')
    await search('bear')
    fireEvent.click(await screen.findByRole('button', { name: 'Open The Bear' }))
    await screen.findByRole('heading', { name: 'The Bear' })
    return main
  }

  it('shows season marks, opens episodes with theirs, then the cast, with no search box', async () => {
    await openShow()
    expect(screen.queryByRole('combobox')).toBeNull()
    expect(within(row('.season', 'Season 1')).getByText('Downloaded')).toBeTruthy()
    expect(within(row('.season', 'Season 3')).getByText('Partly downloaded')).toBeTruthy()
    expect(screen.queryByText('Episode 1')).toBeNull()

    fireEvent.click(within(row('.season', 'Season 3')).getByRole('button', { expanded: false }))
    const first = row('.ep', 'Episode 1')
    expect(within(first).getByText('Downloaded')).toBeTruthy()
    expect(within(row('.ep', 'Episode 2')).queryByText('Downloaded')).toBeNull()
    expect(screen.getByText('Jeremy Allen White')).toBeTruthy()
  })

  it('has Auto and Interactive at all three levels, aimed at the right target', async () => {
    // Nothing found: each press ends at once, so the next level's button is still a button.
    const main = await openShow({ 'grab.auto': () => ({ status: 'noMatch', title: 'x', waiting: [] }) })
    // A press has ended once main was asked and no button is busy any more.
    const pressed = async (count: number) => {
      await waitFor(() => expect(main.payloads('grab.auto')).toHaveLength(count))
      await waitFor(() => expect(screen.queryByRole('button', { name: 'Working on it…' })).toBeNull())
    }
    fireEvent.click(within(screen.getByRole('button', { name: 'Auto' }).closest('.btns') as HTMLElement).getByRole('button', { name: 'Auto' }))
    await pressed(1)

    fireEvent.click(within(row('.season', 'Season 3')).getAllByRole('button', { name: 'Auto: download the best copy' })[0]!)
    await pressed(2)
    fireEvent.click(within(row('.season', 'Season 3')).getByRole('button', { expanded: false }))
    fireEvent.click(within(row('.ep', 'Episode 2')).getByRole('button', { name: 'Auto: download the best copy' }))
    await pressed(3)

    expect(main.payloads('grab.auto')).toEqual([
      { target: { kind: 'show', tmdbId: 10 } },
      { target: { kind: 'season', tmdbId: 10, season: 3 } },
      { target: { kind: 'episode', tmdbId: 10, season: 3, episode: 2 } }
    ])
  })

  it('greys out an episode that has not aired yet, and says when it comes out', async () => {
    await openShow()
    fireEvent.click(within(row('.season', 'Season 3')).getByRole('button', { expanded: false }))
    const unaired = row('.ep', 'Episode 3')
    expect(within(unaired).getByText('Comes out 1 January 2099')).toBeTruthy()
    for (const b of within(unaired).getAllByRole('button')) expect((b as HTMLButtonElement).disabled).toBe(true)
    expect(within(row('.ep', 'Episode 2')).getByText('Aired 26 June 2024')).toBeTruthy()
  })

  it('Interactive on a season opens the list for that season, and Back returns to the show', async () => {
    const main = await openShow({
      'releases.list': ({ target }) => ({ target, title: 'The Bear — Season 3', rows: [], bestId: null, waiting: [], sites: [], filters: null })
    })
    fireEvent.click(within(row('.season', 'Season 3')).getByRole('button', { name: 'Interactive: choose a copy yourself' }))
    await screen.findByText(/The Bear — Season 3/)
    expect(main.payloads('releases.list')).toEqual([{ target: { kind: 'season', tmdbId: 10, season: 3 } }])
    fireEvent.click(screen.getByRole('button', { name: 'Back to the show' }))
    await screen.findByRole('heading', { name: 'The Bear' })
  })

  it('fails with a plain sentence and can try again', async () => {
    let n = 0
    const { AppError } = await import('@shared/errors')
    fakeMain({
      'tv.search': () => [bear],
      'tv.details': () => {
        if (n++ === 0) throw new AppError('NETWORK', 'offline')
        return details(seasons)
      }
    })
    renderScreens('tv')
    await search('bear')
    fireEvent.click(await screen.findByRole('button', { name: 'Open The Bear' }))
    await screen.findByText(/could not reach the internet/)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: 'The Bear' })
  })
})

describe('tv before any search', () => {
  it('shows picks from the latest downloads', async () => {
    fakeMain({ 'tv.recommended': () => ({ basis: 'history', items: [showHit({ tmdbId: 11, title: 'Shogun' })] }) })
    renderScreens('tv')
    await screen.findByRole('heading', { name: 'Recommended for you' })
    expect(screen.getByText('Picked from the shows you downloaded last.')).toBeTruthy()
    expect(screen.getByRole('button', { name: /^Open Shogun/ })).toBeTruthy()
  })

  it('says the picks are what is popular when no show was downloaded yet', async () => {
    fakeMain({ 'tv.recommended': () => ({ basis: 'popular', items: [showHit()] }) })
    renderScreens('tv')
    await screen.findByRole('heading', { name: 'Popular right now' })
    expect(screen.getByRole('button', { name: /^Open The Bear/ })).toBeTruthy()
  })
})
