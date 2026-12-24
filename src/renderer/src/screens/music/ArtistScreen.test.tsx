import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ArtistView, BrowseView, Settings } from '@shared/types'
import { defaultSettings } from '@shared/types'
import { gate, ID, album, albumView, artistView, browseView, mountMusic, song, type Handlers } from './testing'

const start = { screen: 'artist', params: { id: ID.artist } } as const

const albums = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => album({ id: `alb-${from + i}`, title: `Album ${from + i}` }))
const songs = (from: number, count: number) =>
  Array.from({ length: count }, (_, i) => song({ id: `song-${from + i}`, title: `Song ${from + i}` }))

class FakeObserver {
  static all: FakeObserver[] = []
  constructor(private cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
    FakeObserver.all.push(this)
  }
  observe() {}
  disconnect() {
    FakeObserver.all = FakeObserver.all.filter((o) => o !== this)
  }
  /** The bottom of the list scrolls into view. */
  reach() {
    this.cb([{ isIntersecting: true }])
  }
}

/**
 * The bottom of the list scrolls into view. The list starts watching its bottom in an effect that React
 * runs a moment after the page is on screen, so wait for the watcher; the reach itself runs in act so
 * the list has re-rendered (and dropped that watcher) before the test goes on.
 */
async function reachBottom() {
  const observer = await waitFor(() => {
    const last = FakeObserver.all.at(-1)
    if (!last) throw new Error('the list is not watching its bottom yet')
    return last
  })
  act(() => observer.reach())
}

beforeEach(() => {
  FakeObserver.all = []
  vi.stubGlobal('IntersectionObserver', FakeObserver)
})
afterEach(() => vi.unstubAllGlobals())

const settings = (patch: Partial<Settings['artistView']> = {}): Settings => ({
  ...defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' }),
  artistView: { ...defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' }).artistView, ...patch }
})

async function openTab(name: string) {
  fireEvent.click(await screen.findByRole('tab', { name }))
}

describe('artist page, progressive load', () => {
  it('paints from progress snapshots, holds Albums/Songs back until the full page lands', async () => {
    const full = gate<ArtistView>()
    const { babi } = mountMusic({ 'music.artist': () => full.promise, 'music.browse': () => browseView({ tab: 'albums' }) }, start)

    expect(await screen.findByText(/Loading the artist/)).toBeTruthy()

    babi.emit('music.artistProgress', {
      id: ID.artist,
      artist: artistView({ complete: false, albumCount: 3, songCount: 40, popular: [song({ title: 'In the End' })] })
    })
    expect(await screen.findByRole('heading', { name: 'Linkin Park' })).toBeTruthy()
    expect(screen.getByText('Still gathering everything. Found 3 albums and 40 songs so far.')).toBeTruthy()
    expect(screen.getByText('In the End')).toBeTruthy()

    await openTab('Albums')
    expect(screen.getByText(/full list is still loading/)).toBeTruthy()
    expect(babi.to('music.browse')).toHaveLength(0)

    babi.emit('music.artistProgress', {
      id: ID.artist,
      artist: artistView({ complete: false, albumCount: 8, songCount: 339, popular: [song({ title: 'In the End' })] })
    })
    expect(screen.getByText('Still gathering everything. Found 8 albums and 339 songs so far.')).toBeTruthy()

    full.resolve(artistView({ popular: [song({ title: 'Numb' })] }))
    await waitFor(() => expect(screen.queryByText(/Still gathering/)).toBeNull())
    await waitFor(() => expect(babi.to('music.browse')).toHaveLength(1))
  })

  it('ignores progress for another artist and anything that arrives after the full page', async () => {
    const full = gate<ArtistView>()
    const { babi } = mountMusic({ 'music.artist': () => full.promise }, start)
    await screen.findByText(/Loading the artist/)

    babi.emit('music.artistProgress', { id: 'someone-else', artist: artistView({ name: 'Someone Else', complete: false }) })
    expect(screen.queryByText('Someone Else')).toBeNull()

    full.resolve(artistView({ name: 'Linkin Park' }))
    await screen.findByRole('heading', { name: 'Linkin Park' })
    babi.emit('music.artistProgress', { id: ID.artist, artist: artistView({ name: 'Older snapshot', complete: false }) })
    expect(screen.queryByText('Older snapshot')).toBeNull()
    expect(screen.getByRole('heading', { name: 'Linkin Park' })).toBeTruthy()
  })

  it('opens on Popular songs: the ten from the page, no paging call', async () => {
    const popular = songs(1, 10)
    const { babi } = mountMusic({ 'music.artist': () => artistView({ popular }) }, start)
    const panel = await screen.findByRole('tabpanel')
    expect(within(panel).getAllByRole('button', { name: /^Song \d+$/ })).toHaveLength(10)
    expect(screen.getByRole('tab', { name: 'Popular songs' }).getAttribute('aria-selected')).toBe('true')
    expect(babi.to('music.browse')).toHaveLength(0)
  })

  it('shows the artist mark, and a retry when the page cannot load', async () => {
    let n = 0
    mountMusic(
      {
        'music.artist': () => {
          if (++n === 1) throw new Error('boom')
          return artistView()
        }
      },
      start
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    await screen.findByRole('heading', { name: 'Linkin Park' })
    expect(screen.getByText('Partly downloaded')).toBeTruthy()
  })
})

describe('artist page, albums and songs', () => {
  const albumsHandlers = (browse: Handlers['music.browse']): Handlers => ({
    'music.artist': () => artistView(),
    'settings.get': () => settings(),
    'music.browse': browse
  })

  it('asks for the saved sort and hidden kinds, defaults being Most popular and Live/Remix/Demo hidden', async () => {
    const { babi } = mountMusic(
      albumsHandlers(() =>
        browseView({ albums: albums(1, 2), total: 2, kindCounts: { Studio: 8, Live: 3, Remix: 1, Demo: 2, Compilation: 4 } })
      ),
      start
    )
    await openTab('Albums')
    await screen.findByText('Album 1')
    expect(babi.to('music.browse')).toEqual([
      { artistId: ID.artist, tab: 'albums', sort: 'popular', hiddenKinds: ['Live', 'Remix', 'Demo'], offset: 0 }
    ])
    expect(screen.getByRole('button', { name: /3 hidden/ })).toBeTruthy()
    expect(screen.getByText('Showing 2 of 2')).toBeTruthy()
  })

  it('tells the catalog which tab is on screen, so that tab\u2019s requests go first', async () => {
    const { babi } = mountMusic(albumsHandlers(() => browseView({ albums: albums(1, 1), total: 1 })), start)
    await openTab('Albums')
    await screen.findByText('Album 1')
    fireEvent.click(screen.getByRole('tab', { name: 'Popular songs' }))
    expect(babi.to('music.artistTab')).toEqual([
      { id: ID.artist, tab: 'albums' },
      { id: ID.artist, tab: 'popular' }
    ])
  })

  it('uses what the user saved last time', async () => {
    const { babi } = mountMusic(
      {
        ...albumsHandlers(() => browseView({ tab: 'songs', songs: songs(1, 1), total: 1 })),
        'settings.get': () => settings({ sort: { albums: 'popular', songs: 'az' }, hidden: { albums: [], songs: ['Live'] } })
      },
      start
    )
    await openTab('Songs')
    await screen.findByText('Song 1')
    expect(babi.to('music.browse')[0]).toMatchObject({ tab: 'songs', sort: 'az', hiddenKinds: ['Live'] })
  })

  it('filter panel lists only kinds present, with counts, and ticking one refetches from the top and is remembered', async () => {
    const { babi } = mountMusic(
      albumsHandlers((req) =>
        browseView({
          albums: albums(1, 2),
          total: req.hiddenKinds.length === 3 ? 12 : 18,
          kindCounts: { Studio: 8, Live: 3, Remix: 1, Demo: 2, Compilation: 4 }
        })
      ),
      start
    )
    await openTab('Albums')
    await screen.findByText('Showing 2 of 12')

    fireEvent.click(screen.getByRole('button', { name: /3 hidden/ }))
    const panel = screen.getByRole('group', { name: 'Show these kinds' })
    expect(within(panel).getAllByRole('checkbox')).toHaveLength(5)
    expect(within(panel).queryByText('Soundtrack')).toBeNull()
    expect((within(panel).getByRole('checkbox', { name: /Studio/ }) as HTMLInputElement).checked).toBe(true)
    expect((within(panel).getByRole('checkbox', { name: /Live/ }) as HTMLInputElement).checked).toBe(false)

    fireEvent.click(within(panel).getByRole('checkbox', { name: /Live/ }))
    await screen.findByText('Showing 2 of 18')
    expect(babi.to('music.browse').at(-1)).toMatchObject({ hiddenKinds: ['Remix', 'Demo'], offset: 0 })
    expect(babi.to('settings.update')).toEqual([{ patch: { artistView: expect.objectContaining({ hidden: expect.objectContaining({ albums: ['Remix', 'Demo'] }) }) } }])
    expect(screen.getByRole('button', { name: /2 hidden/ })).toBeTruthy()
  })

  it('Show everything clears the filter, and unticking hides a kind again', async () => {
    const { babi } = mountMusic(
      albumsHandlers(() => browseView({ tab: 'songs', songs: songs(1, 1), total: 1, kindCounts: { Original: 10, Live: 3 } })),
      start
    )
    await openTab('Songs')
    await screen.findByText('Song 1')
    fireEvent.click(screen.getByRole('button', { name: /4 hidden|1 hidden/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Show everything' }))
    await waitFor(() => expect(babi.to('music.browse').at(-1)).toMatchObject({ hiddenKinds: [] }))
    expect(screen.getByRole('button', { name: /Filter/ })).toBeTruthy()

    fireEvent.click(within(screen.getByRole('group', { name: 'Show these kinds' })).getByRole('checkbox', { name: /Original/ }))
    await waitFor(() => expect(babi.to('music.browse').at(-1)).toMatchObject({ hiddenKinds: ['Original'] }))
  })

  it('says how to get results back when the filter leaves nothing', async () => {
    mountMusic(albumsHandlers(() => browseView({ albums: [], total: 0, kindCounts: { Live: 3 } })), start)
    await openTab('Albums')
    await screen.findByText('Nothing to show. Open Filter and pick Show everything.')
  })

  it('sort menu: pick Newest refetches from offset 0 and the menu closes', async () => {
    const { babi } = mountMusic(albumsHandlers(() => browseView({ albums: albums(1, 2), total: 2 })), start)
    await openTab('Albums')
    await screen.findByText('Album 1')

    fireEvent.click(screen.getByRole('button', { name: /Sort: Most popular/ }))
    const menu = screen.getByRole('menu')
    expect(within(menu).getByRole('menuitemradio', { name: 'Most popular' }).getAttribute('aria-checked')).toBe('true')
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Newest' }))

    expect(screen.queryByRole('menu')).toBeNull()
    await screen.findByRole('button', { name: /Sort: Newest/ })
    await waitFor(() => expect(babi.to('music.browse').at(-1)).toMatchObject({ sort: 'newest', offset: 0 }))
    expect(babi.to('settings.update').at(-1)).toEqual({ patch: { artistView: expect.objectContaining({ sort: { albums: 'newest', songs: 'popular' } }) } })
  })

  it('a click elsewhere or Escape closes an open panel', async () => {
    mountMusic(albumsHandlers(() => browseView({ albums: albums(1, 1), total: 1 })), start)
    await openTab('Albums')
    await screen.findByText('Album 1')
    fireEvent.click(screen.getByRole('button', { name: /Sort:/ }))
    expect(screen.getByRole('menu')).toBeTruthy()
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('menu')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /Filter|hidden/ }))
    expect(screen.getByRole('group', { name: 'Show these kinds' })).toBeTruthy()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('group', { name: 'Show these kinds' })).toBeNull()
  })

  it('adds the next page when the bottom is reached, until everything is shown', async () => {
    const { babi } = mountMusic(
      albumsHandlers((req) =>
        req.offset === 0
          ? browseView({ albums: albums(1, 10), total: 14, hasMore: true, nextOffset: 10 })
          : browseView({ albums: albums(11, 4), total: 14, hasMore: false, nextOffset: 14 })
      ),
      start
    )
    await openTab('Albums')
    await screen.findByText('Album 10')
    expect(screen.getByText('Showing 10 of 14')).toBeTruthy()
    expect(screen.queryByText('Album 11')).toBeNull()

    await reachBottom()
    await screen.findByText('Album 14')
    expect(babi.to('music.browse').map((r) => r.offset)).toEqual([0, 10])
    expect(screen.getByText('Album 1')).toBeTruthy()
    expect(screen.getByText('Showing 14 of 14')).toBeTruthy()
    expect(screen.getByText('That is everything.')).toBeTruthy()
    expect(FakeObserver.all).toHaveLength(0)
  })

  it('does not ask for a page twice while one is on its way', async () => {
    const second = gate<BrowseView>()
    const { babi } = mountMusic(
      albumsHandlers((req) =>
        req.offset === 0 ? browseView({ albums: albums(1, 10), total: 20, hasMore: true, nextOffset: 10 }) : second.promise
      ),
      start
    )
    await openTab('Albums')
    await screen.findByText('Album 10')
    await reachBottom()
    await waitFor(() => expect(babi.to('music.browse')).toHaveLength(2))
    await waitFor(() => expect(FakeObserver.all).toHaveLength(0))
    second.resolve(browseView({ albums: albums(11, 10), total: 20, hasMore: false, nextOffset: 20 }))
    await screen.findByText('Album 20')
    expect(babi.to('music.browse')).toHaveLength(2)
  })

  it('drops a page that arrives after the sort changed', async () => {
    const late = gate<BrowseView>()
    mountMusic(
      albumsHandlers((req) => {
        if (req.offset === 10) return late.promise
        return req.sort === 'popular'
          ? browseView({ albums: albums(1, 10), total: 20, hasMore: true, nextOffset: 10 })
          : browseView({ albums: [album({ id: 'x', title: 'Oldest first' })], total: 1 })
      }),
      start
    )
    await openTab('Albums')
    await screen.findByText('Album 10')
    await reachBottom()

    fireEvent.click(screen.getByRole('button', { name: /Sort:/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Oldest' }))
    await screen.findByText('Oldest first')

    late.resolve(browseView({ albums: albums(11, 10), total: 20 }))
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText('Album 11')).toBeNull()
    expect(screen.getByText('Showing 1 of 1')).toBeTruthy()
  })

  it('labels other versions of a song and offers Auto/Interactive on each', async () => {
    mountMusic(
      albumsHandlers(() =>
        browseView({
          tab: 'songs',
          songs: [song({ title: 'Numb' }), song({ id: 'live', title: 'Numb', kind: 'Live', versionOf: ID.song })],
          total: 2,
          kindCounts: { Original: 1, Live: 1 }
        })
      ),
      start
    )
    await openTab('Songs')
    await screen.findByText('Live')
    expect(screen.getAllByRole('button', { name: 'Auto' })).toHaveLength(2)
    expect(screen.getAllByRole('button', { name: 'Interactive' })).toHaveLength(2)
  })

  it('keeps each tab\u2019s own sort and filter when switching between them', async () => {
    const { babi } = mountMusic(
      albumsHandlers((req) => browseView({ tab: req.tab, albums: albums(1, 1), songs: songs(1, 1), total: 1 })),
      start
    )
    await openTab('Albums')
    await screen.findByText('Album 1')
    fireEvent.click(screen.getByRole('button', { name: /Sort:/ }))
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'A–Z' }))
    await waitFor(() => expect(babi.to('music.browse').at(-1)).toMatchObject({ tab: 'albums', sort: 'az' }))

    await openTab('Songs')
    await screen.findByText('Song 1')
    expect(babi.to('music.browse').at(-1)).toMatchObject({ tab: 'songs', sort: 'popular' })
    await openTab('Albums')
    await waitFor(() => expect(babi.to('music.browse').at(-1)).toMatchObject({ tab: 'albums', sort: 'az' }))
  })

  it('opens an album page from the list', async () => {
    mountMusic(
      { ...albumsHandlers(() => browseView({ albums: albums(1, 1), total: 1 })), 'music.album': () => albumView({ title: 'Album 1' }) },
      start
    )
    await openTab('Albums')
    fireEvent.click(await screen.findByRole('button', { name: 'Album 1' }))
    await screen.findByRole('button', { name: 'Download album' })
    expect(screen.getByRole('button', { name: 'Back to the artist' })).toBeTruthy()
  })
})
