import { describe, expect, it, vi } from 'vitest'
import type { AlbumRow, SongRow } from '@shared/types'
import { LP, REC, RG, anId, fakeClock, insertSongHistory, lbPost, linkinParkRoutes, musicKit, type Kit } from '@test/helpers/music'
import { PAGE_SIZE, addReleases, artistView, browse, buildModel, emptyGathered, type ArtistModel } from './artist'
import { GATHER_PATIENCE_MS } from './index'
import { BUSY_PATIENCE_MS, BUSY_WAITS_MS } from './client'
import { loadHistory } from './marks'
import { createTestDb } from '@test/helpers/db'

const titles = (rows: { title: string }[]) => rows.map((r) => r.title)

/** Every song of the artist, reading the Songs tab ten at a time. */
async function allSongs(catalog: ReturnType<typeof musicKit>['catalog'], sort: 'popular' | 'newest' | 'oldest' | 'az' = 'popular'): Promise<SongRow[]> {
  const songs: SongRow[] = []
  for (let offset = 0; ; ) {
    const page = await catalog.browse({ artistId: LP, tab: 'songs', sort, hiddenKinds: [], offset })
    songs.push(...page.songs)
    if (!page.hasMore) return songs
    offset = page.nextOffset
  }
}

describe('artist page', () => {
  it('pages through every release until MusicBrainz has no more, starting each page after what came back', async () => {
    const { catalog, log } = musicKit(linkinParkRoutes())
    await catalog.artist(LP)
    const pages = log.filter((l) => l.url.includes('/release?')).map((l) => /offset=(\d+)/.exec(l.url)![1])
    // 3 releases came back on the first page and 3 on the second: not 0, 100, 200
    expect(pages).toEqual(['0', '3', '6'])
    expect(log.filter((l) => l.url.includes('/release?')).every((l) => l.url.includes('limit=100') && l.url.includes('status=official'))).toBe(true)
  })

  it('assembles the header', async () => {
    const { catalog } = musicKit(linkinParkRoutes())
    const view = await catalog.artist(LP)
    expect(view).toMatchObject({ id: LP, name: 'Linkin Park', about: 'Group · United States', active: '1996', pictureUrl: `babi-img://music/artist/${LP}`, complete: true })
  })

  it('counts albums (EPs included, singles not) and every song', async () => {
    const view = await musicKit(linkinParkRoutes()).catalog.artist(LP)
    // Hybrid Theory, Meteora, Live in Texas, Greatest Hits, Rare Demo (EP); the Numb single and the radio session are not albums
    expect(view.albumCount).toBe(5)
    // 7 originals + Numb live + Numb remix + Crawling live + Lost Track demo
    expect(view.songCount).toBe(11)
  })

  it('popular songs are the originals, most played first, one row per song', async () => {
    const view = await musicKit(linkinParkRoutes()).catalog.artist(LP)
    expect(titles(view.popular)).toEqual(['In the End', 'Numb', 'Crawling', 'Somewhere I Belong', 'Faint', 'One Step Closer', 'Pts.OF.Athrty'])
    expect(view.popular.map((s) => s.listens)).toEqual([3_000_000, 2_620_000, 1_500_000, 1_200_000, 1_000_000, 800_000, 500_000])
    expect(view.popular.every((s) => s.kind === 'Original')).toBe(true)
  })

  it('when ListenBrainz refuses the top songs (401, wants a token), ranks them by each page’s recording plays', async () => {
    const counts = { [REC.ITE]: 3_000_000, [REC.NUMB]: 2_000_000, [REC.NUMB_SINGLE]: 620_000, [REC.FAINT]: 900_000 }
    const { catalog, log } = musicKit([
      { match: `/popularity/top-recordings-for-artist/${LP}`, status: 401, body: { code: 401, error: 'you need to provide an Auth token for this endpoint' } },
      { match: lbPost('recording'), body: Object.entries(counts).map(([id, n]) => ({ recording_mbid: id, total_listen_count: n })) },
      ...linkinParkRoutes()
    ])
    const view = await catalog.artist(LP)
    expect(view.complete).toBe(true)
    expect(view.popular.slice(0, 3).map((s) => [s.title, s.listens])).toEqual([['In the End', 3_000_000], ['Numb', 2_000_000], ['Faint', 900_000]])
    // one plays call per release page, never one per song
    expect(log.filter((l) => l.body?.includes('recording_mbids'))).toHaveLength(3)
  })

  it('shows the page without plays when ListenBrainz refuses every call', async () => {
    const { catalog } = musicKit([{ match: 'api.listenbrainz.org', status: 401, body: { code: 401 } }, ...linkinParkRoutes()])
    const view = await catalog.artist(LP)
    expect(view).toMatchObject({ name: 'Linkin Park', albumCount: 5, songCount: 11, complete: true })
    expect(view.popular.every((s) => s.listens === 0)).toBe(true)
  })

  it('files a song under the first studio album it came out on, even when a single came earlier', async () => {
    const view = await musicKit(linkinParkRoutes()).catalog.artist(LP)
    const numb = view.popular.find((s) => s.title === 'Numb')!
    // the single (2003-01-10) predates Meteora (2003-03-25); the compilation (2010) is later still
    expect(numb).toMatchObject({ album: 'Meteora', albumId: RG.ME, albumType: 'Album', year: '2003', id: REC.NUMB, artist: 'Linkin Park', artistId: LP })
    expect(numb.coverUrl).toBe(`babi-img://music/cover/${RG.ME}`)
    expect(view.popular.find((s) => s.title === 'In the End')!.albumId).toBe(RG.HT)
  })

  it('shows at most ten popular songs, however many the artist has', () => {
    const view = artistView(bigModel({ albums: 4, songsPerAlbum: 6 }), loadHistory(createTestDb()), true)
    expect(view.popular).toHaveLength(10)
    expect(view.songCount).toBe(24)
  })

  it('reads plays of other versions by recording, and of an original by title', async () => {
    const { catalog } = musicKit(linkinParkRoutes())
    const songs = await allSongs(catalog)
    const by = (title: string, kind: string) => songs.find((s) => s.title === title && s.kind === kind)!
    expect(by('Numb (Jay-Z remix)', 'Remix').listens).toBe(100_000)
    // every live take of Numb is one row; Crawling live is another
    expect(songs.filter((s) => s.kind === 'Live').map((s) => [s.title, s.listens])).toEqual([['Numb', 60_000], ['Crawling', 40_000]])
    expect(by('Lost Track (demo)', 'Demo')).toMatchObject({ album: 'Rare Demo', albumType: 'EP', year: '' })
  })

  it('a version row says which original it sits under', async () => {
    const { catalog } = musicKit(linkinParkRoutes())
    const songs = await allSongs(catalog)
    expect(songs.find((s) => s.kind === 'Remix')!.versionOf).toBe(REC.NUMB)
    expect(songs.find((s) => s.kind === 'Live' && s.title === 'Crawling')!.versionOf).toBe(REC.CRAWL)
    expect(songs.find((s) => s.kind === 'Demo')!.versionOf).toBeNull()
    expect(songs.filter((s) => s.kind === 'Original').every((s) => s.versionOf === null)).toBe(true)
  })

  it('emits snapshots while the slow load runs, each fuller than the last, then answers with the whole page', async () => {
    const kit = musicKit(linkinParkRoutes())
    const view = await kit.catalog.artist(LP)
    const snaps = kit.events.filter((e) => e.event === 'music.artistProgress').map((e) => (e.payload as { id: string; artist: typeof view }).artist)
    expect(snaps.length).toBeGreaterThanOrEqual(3)
    expect(snaps.every((s) => !s.complete)).toBe(true)
    // The header first, before anything else came.
    expect(snaps[0]).toMatchObject({ songCount: 0, popular: [] })
    expect(snaps.map((s) => s.songCount)).toEqual([...snaps.map((s) => s.songCount)].sort((a, b) => a - b))
    // Popular from ListenBrainz's top list before the songs are in.
    const early = snaps.find((s) => s.popular.length > 0)!
    expect(early.songCount).toBeLessThan(view.songCount)
    expect(early.popular[0]!.title).toBe('In the End')
    // The album list is whole before the songs are.
    const albums = snaps.find((s) => s.albumsComplete)!
    expect(albums.albumCount).toBe(view.albumCount)
    expect(albums.songCount).toBeLessThan(view.songCount)
    expect(kit.events.every((e) => (e.payload as { id: string }).id === LP)).toBe(true)
    expect(view).toMatchObject({ complete: true, albumsComplete: true })
  })

  it('without ListenBrainz\'s top list, asks the first releases page (Popular) ahead of the album list', async () => {
    // A clock whose pauses take a turn of the event loop, as real ones do: ListenBrainz answers meanwhile.
    const clock = fakeClock()
    const realish = { ...clock, sleep: async (ms: number) => (await new Promise((r) => setImmediate(r)), clock.sleep(ms)) }
    const { catalog, log } = musicKit(
      [
        { match: `/popularity/top-recordings-for-artist/${LP}`, status: 401, body: { code: 401 } },
        { match: lbPost('recording'), body: [] },
        ...linkinParkRoutes()
      ],
      { clock: realish }
    )
    await catalog.artist(LP)
    const mb = log.filter((l) => l.host === 'musicbrainz.org').map((l) => l.url.replace(/^.*\/ws\/2\//, '').replace(/\?.*offset=(\d+).*$/, ' $1'))
    expect(mb.slice(0, 3)).toEqual([expect.stringMatching(/^artist\//), 'release 0', 'release-group 0'])
  })

  describe('the tab on screen goes first in MusicBrainz\'s line, requests already waiting included', () => {
    const ALBUM = '00000000-0000-4000-8000-000000000001'
    /**
     * MusicBrainz's asks after an album page held under way: meanwhile the album list's first page
     * and Popular's first releases page (no top list from ListenBrainz) both wait in line, and
     * `meanwhile` runs (the user switching tabs).
     */
    async function lineAfter(meanwhile: (catalog: Kit['catalog']) => void): Promise<string[]> {
      const clock = fakeClock()
      const realish = { ...clock, sleep: async (ms: number) => (await new Promise((r) => setImmediate(r)), clock.sleep(ms)) }
      const artistIn = Promise.withResolvers<void>()
      const albumIn = Promise.withResolvers<void>()
      const [artistRoute, ...rest] = linkinParkRoutes()
      const { catalog, log } = musicKit(
        [
          { match: `/popularity/top-recordings-for-artist/${LP}`, status: 401, body: { code: 401 } },
          { match: lbPost('recording'), body: [] },
          { match: `/release-group/${ALBUM}`, status: 404, body: { error: 'Not Found' }, hold: () => albumIn.promise },
          { ...artistRoute!, hold: () => artistIn.promise },
          ...rest
        ],
        { clock: realish }
      )
      const asked = (part: string) => log.some((l) => l.url.includes(part))
      const page = catalog.artist(LP)
      await vi.waitFor(() => expect(asked(`/artist/${LP}`)).toBe(true))
      // Asked while the artist comes, the album page (priority 1) is next in line, and is held.
      const album = catalog.album(ALBUM).catch(() => undefined)
      artistIn.resolve()
      await vi.waitFor(() => expect(asked(ALBUM) && asked('/top-recordings-for-artist/')).toBe(true))
      for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r))
      meanwhile(catalog)
      albumIn.resolve()
      await Promise.all([page, album])
      const mb = log.filter((l) => l.host === 'musicbrainz.org').map((l) => l.url.replace(/^.*\/ws\/2\//, '').replace(/\?.*offset=(\d+).*$/, ' $1'))
      return mb.slice(mb.findIndex((u) => u.includes(ALBUM)) + 1)
    }

    it('on Popular, its first releases page goes ahead of the album list', async () => {
      expect((await lineAfter(() => undefined)).slice(0, 2)).toEqual(['release 0', 'release-group 0'])
    })

    it('opening the Albums tab moves the album list ahead of the Popular page already waiting', async () => {
      expect((await lineAfter((c) => c.artistTab(LP, 'albums'))).slice(0, 3)).toEqual(['release-group 0', 'release-group 4', 'release 0'])
    })

    it('back on Popular, Popular goes first again', async () => {
      const line = await lineAfter((c) => {
        c.artistTab(LP, 'albums')
        c.artistTab(LP, 'popular')
      })
      expect(line.slice(0, 2)).toEqual(['release 0', 'release-group 0'])
    })

    it('a new visit opens on Popular, whatever tab the last one ended on', async () => {
      const line = await lineAfter((c) => {
        c.artistTab(LP, 'albums')
        void c.artist(LP)
      })
      expect(line.slice(0, 2)).toEqual(['release 0', 'release-group 0'])
    })
  })

  it('takes the album list from the release groups, a few calls, before the releases page', async () => {
    const { catalog, log } = musicKit(linkinParkRoutes())
    await catalog.artist(LP)
    const mb = log.filter((l) => l.host === 'musicbrainz.org').map((l) => l.url.replace(/^.*\/ws\/2\//, '').replace(/\?.*offset=(\d+).*$/, ' $1'))
    // The artist, then the album list: the releases (songs) start once ListenBrainz said which songs are popular.
    expect(mb).toEqual([expect.stringMatching(/^artist\//), 'release-group 0', 'release-group 4', 'release 0', 'release 3', 'release 6'])
    expect(log.find((l) => l.url.includes('/release-group?'))!.url).toContain('release-group-status=website-default&type=album|ep|single')
  })

  it('opens the Albums tab once the album list is whole, before the songs are in', async () => {
    const routes = linkinParkRoutes()
    // The last release page is slow to come (MusicBrainz busy), so the songs are still loading.
    const kit = musicKit([{ match: `/release?fmt=json&limit=100&offset=6&artist=${LP}`, replies: [{ status: 503 }, { status: 503 }, { body: routes[5]!.body }] }, ...routes])
    let songsIn = false
    const full = kit.catalog.artist(LP).then((view) => {
      songsIn = true
      return view
    })
    await kit.until((e) => e.event === 'music.artistProgress' && e.payload.artist.albumsComplete)
    const page = await kit.catalog.browse({ artistId: LP, tab: 'albums', sort: 'az', hiddenKinds: [], offset: 0 })
    expect(songsIn).toBe(false)
    expect(page.total).toBe((await full).albumCount)
  })

  it('answers a second visit from memory without asking or emitting anything', async () => {
    const kit = musicKit(linkinParkRoutes())
    await kit.catalog.artist(LP)
    const asked = kit.log.length
    const events = kit.events.length
    await kit.catalog.artist(LP)
    await kit.catalog.browse({ artistId: LP, tab: 'albums', sort: 'popular', hiddenKinds: [], offset: 0 })
    expect(kit.log).toHaveLength(asked)
    expect(kit.events).toHaveLength(events)
  })

  it('after a restart, builds the page from the one-day disk cache: no request, no progress events', async () => {
    const kit = musicKit(linkinParkRoutes())
    const first = await kit.catalog.artist(LP)
    const asked = kit.log.length
    kit.events.length = 0
    const again = await kit.restart().artist(LP)
    expect(kit.log).toHaveLength(asked)
    expect(kit.events).toHaveLength(0)
    expect(again).toEqual(first)
  })

  it('asks again once the cache has expired', async () => {
    const kit = musicKit(linkinParkRoutes())
    await kit.catalog.artist(LP)
    const asked = kit.log.length
    kit.clock.advance(24 * 3600 * 1000)
    await kit.catalog.artist(LP)
    expect(kit.log).toHaveLength(asked * 2)
  })

  it('loads once when the page and a tab ask at the same time', async () => {
    const kit = musicKit(linkinParkRoutes())
    await Promise.all([kit.catalog.artist(LP), kit.catalog.browse({ artistId: LP, tab: 'songs', sort: 'az', hiddenKinds: [], offset: 0 })])
    expect(kit.log.filter((l) => l.url.includes('/release?'))).toHaveLength(3)
  })

  it('says so when there is no such artist', async () => {
    const { catalog } = musicKit([{ match: '/artist/', status: 404, body: { error: 'Not Found' } }])
    await expect(catalog.artist(LP)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('an artist with no releases has an empty page, not an error', async () => {
    const { catalog } = musicKit([
      { match: `/artist/${LP}`, body: { id: LP, name: 'Nobody', type: 'Person' } },
      { match: '/release-group?', body: { 'release-groups': [], 'release-group-count': 0 } },
      { match: '/release?', body: { releases: [], 'release-count': 0 } },
      { match: '/popularity/', body: [] }
    ])
    const view = await catalog.artist(LP)
    expect(view).toMatchObject({ name: 'Nobody', albumCount: 0, songCount: 0, popular: [], mark: 'none', complete: true })
    expect(await catalog.browse({ artistId: LP, tab: 'songs', sort: 'popular', hiddenKinds: [], offset: 0 })).toMatchObject({ total: 0, hasMore: false, songs: [] })
  })

  it('a release page MusicBrainz refuses partway is asked again after a pause, and the page completes', async () => {
    const routes = linkinParkRoutes()
    const kit = musicKit([{ match: `offset=3&artist=${LP}`, replies: [{ status: 500 }, { body: routes[4]!.body }] }, ...routes])
    const view = await kit.catalog.artist(LP)
    expect(view).toMatchObject({ complete: true, songCount: 11 })
    expect(kit.clock.waits).toContain(GATHER_PATIENCE_MS[0])
    expect(kit.log.filter((l) => l.url.includes(`offset=3&artist=${LP}`))).toHaveLength(2)
  })

  it('a release page MusicBrainz stays busy for is waited out once, by the client, then the visit says busy', async () => {
    const routes = linkinParkRoutes()
    const kit = musicKit([{ match: `offset=3&artist=${LP}`, status: 503, headers: { 'retry-after': '0' }, body: '' }, ...routes])
    await expect(kit.catalog.artist(LP)).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
    // The client's own pauses only (1 s growing to 30 s, 5 minutes in all), never the artist page's
    // longer ones on top, which would start the 5 minutes over three more times.
    const asked = kit.log.filter((l) => l.url.includes(`offset=3&artist=${LP}`)).length
    expect(asked).toBeLessThanOrEqual(BUSY_WAITS_MS.length + Math.ceil(BUSY_PATIENCE_MS / BUSY_WAITS_MS.at(-1)!))
    expect(kit.clock.waits).not.toContain(GATHER_PATIENCE_MS[1])
    expect(kit.clock.waits).not.toContain(GATHER_PATIENCE_MS[2])
  })

  it('when MusicBrainz keeps failing past every pause, the visit fails and the next one starts over', async () => {
    const routes = linkinParkRoutes()
    const refusals = GATHER_PATIENCE_MS.length + 1
    const kit = musicKit([{ match: `offset=3&artist=${LP}`, replies: [...Array.from({ length: refusals }, () => ({ status: 500 })), { body: routes[4]!.body }] }, ...routes])
    await expect(kit.catalog.artist(LP)).rejects.toMatchObject({ code: 'NETWORK' })
    expect(kit.log.filter((l) => l.url.includes(`offset=3&artist=${LP}`))).toHaveLength(refusals)
    const view = await kit.catalog.artist(LP)
    expect(view.songCount).toBe(11)
  })
})

describe('artist page: leaving it pauses the gathering', () => {
  const releases = (kit: Kit) => kit.log.filter((l) => l.url.includes('/release?')).map((l) => /offset=(\d+)/.exec(l.url)![1])
  // "Nothing more is asked" has no event to await: give any request that could still go out a few
  // real milliseconds to show up (the fake clock makes every pacer wait instant).
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20))

  it('a left page drops its slow request under way, asks nothing more, and the next visit resumes where it stopped', async () => {
    const routes = linkinParkRoutes()
    const slow = Promise.withResolvers<void>()
    const kit = musicKit([{ match: `/release?fmt=json&limit=100&offset=3&artist=${LP}`, hold: () => slow.promise, body: routes[4]!.body }, ...routes])
    let firstDone = false
    const first = kit.catalog.artist(LP, kit.catalog.openPage()).then((view) => ((firstDone = true), view))
    await vi.waitFor(() => expect(releases(kit)).toEqual(['0', '3']))

    // The user opens another page while the second release page is under way.
    kit.catalog.openPage()
    slow.resolve()
    await settle()
    expect(releases(kit)).toEqual(['0', '3'])
    expect(firstDone).toBe(false)

    // Back on the artist: what came is painted at once, then the dropped page is asked again and the rest follows.
    const before = kit.events.length
    const again = await kit.catalog.artist(LP, kit.catalog.openPage())
    const repainted = kit.events[before]
    if (repainted?.event !== 'music.artistProgress') throw new Error(`no snapshot on return: ${repainted?.event}`)
    expect(repainted.payload.id).toBe(LP)
    expect(repainted.payload.artist.songCount).toBeGreaterThan(0)
    expect(again).toMatchObject({ complete: true, songCount: 11 })
    // Offset 0 is not asked twice; offset 3 is, since its first answer was dropped.
    expect(releases(kit)).toEqual(['0', '3', '3', '6'])
    expect(await first).toEqual(again)
  })

  it('keeps gathering while the page is on screen, its own tabs included', async () => {
    const kit = musicKit(linkinParkRoutes())
    const signal = kit.catalog.openPage()
    const [view, songs] = await Promise.all([
      kit.catalog.artist(LP, signal),
      kit.catalog.browse({ artistId: LP, tab: 'songs', sort: 'az', hiddenKinds: [], offset: 0 })
    ])
    expect(view.complete).toBe(true)
    expect(songs.total).toBe(11)
  })
})

describe('artist page: Downloaded marks', () => {
  it('marks a song downloaded from any of the recordings that make it up', async () => {
    const kit = musicKit(linkinParkRoutes())
    // Numb was downloaded from the compilation's recording, not the one filed under Meteora
    insertSongHistory(kit.db, REC.NUMB_COMP, RG.COMP)
    const view = await kit.catalog.artist(LP)
    expect(view.popular.find((s) => s.title === 'Numb')!.mark).toBe('downloaded')
    expect(view.popular.find((s) => s.title === 'Faint')!.mark).toBe('none')
  })

  it('marks an album partly, then downloaded, as its tracks are downloaded', async () => {
    const kit = musicKit(linkinParkRoutes())
    const albums = async () => (await kit.catalog.browse({ artistId: LP, tab: 'albums', sort: 'az', hiddenKinds: [], offset: 0 })).albums
    const meteora = async () => (await albums()).find((a) => a.id === RG.ME)!.mark
    expect(await meteora()).toBe('none')
    insertSongHistory(kit.db, REC.SIB, RG.ME)
    expect(await meteora()).toBe('partly')
    insertSongHistory(kit.db, REC.NUMB, RG.ME)
    insertSongHistory(kit.db, REC.FAINT, RG.ME)
    expect(await meteora()).toBe('downloaded')
  })

  it('judges an album by the tracklist of its earliest release, not by a bigger reissue', async () => {
    const kit = musicKit(linkinParkRoutes())
    // Hybrid Theory has 3 tracks in 2000 and a 4th bonus on the 2020 reissue
    for (const id of [REC.OSC, REC.CRAWL, REC.ITE]) insertSongHistory(kit.db, id, RG.HT)
    const ht = (await kit.catalog.browse({ artistId: LP, tab: 'albums', sort: 'az', hiddenKinds: [], offset: 0 })).albums.find((a) => a.id === RG.HT)!
    expect(ht.mark).toBe('downloaded')
  })

  it('marks the artist partly while some songs are missing, downloaded when every original is', async () => {
    const kit = musicKit(linkinParkRoutes())
    insertSongHistory(kit.db, REC.NUMB, RG.ME)
    expect((await kit.catalog.artist(LP)).mark).toBe('partly')
    for (const id of [REC.ITE, REC.CRAWL, REC.SIB, REC.FAINT, REC.OSC, REC.PTS]) insertSongHistory(kit.db, id, RG.HT)
    expect((await kit.catalog.artist(LP)).mark).toBe('downloaded')
  })
})

describe('browse', () => {
  const open = (opts: Partial<Parameters<ReturnType<typeof musicKit>['catalog']['browse']>[0]> = {}) => {
    const kit = musicKit(linkinParkRoutes())
    return kit.catalog.browse({ artistId: LP, tab: 'albums', sort: 'popular', hiddenKinds: [], offset: 0, ...opts })
  }

  it('Albums: everything but singles, with the kind of each', async () => {
    const view = await open()
    expect(view.tab).toBe('albums')
    expect(view.songs).toEqual([])
    expect(view.albums.map((a) => [a.title, a.kind, a.type, a.year])).toEqual([
      ['Meteora', 'Studio', 'Album', '2003'],
      ['Hybrid Theory', 'Studio', 'Album', '2000'],
      ['Greatest Hits', 'Compilation', 'Album', '2010'],
      ['Live in Texas', 'Live', 'Album', '2003'],
      ['Rare Demo', 'Demo', 'EP', '']
    ])
    expect(view.albums[0]).toMatchObject({ listens: 1_380_000, artist: 'Linkin Park', artistId: LP, coverUrl: `babi-img://music/cover/${RG.ME}` })
  })

  it('sorts Most popular by plays', async () => {
    expect(titles((await open({ sort: 'popular' })).albums)).toEqual(['Meteora', 'Hybrid Theory', 'Greatest Hits', 'Live in Texas', 'Rare Demo'])
  })

  it('sorts Newest first with undated releases last', async () => {
    expect(titles((await open({ sort: 'newest' })).albums)).toEqual(['Greatest Hits', 'Live in Texas', 'Meteora', 'Hybrid Theory', 'Rare Demo'])
  })

  it('sorts Oldest first with undated releases still last', async () => {
    expect(titles((await open({ sort: 'oldest' })).albums)).toEqual(['Hybrid Theory', 'Meteora', 'Live in Texas', 'Greatest Hits', 'Rare Demo'])
  })

  it('sorts A–Z', async () => {
    expect(titles((await open({ sort: 'az' })).albums)).toEqual(['Greatest Hits', 'Hybrid Theory', 'Live in Texas', 'Meteora', 'Rare Demo'])
  })

  it('hides every release carrying an unticked kind, and still counts every kind present', async () => {
    const view = await open({ hiddenKinds: ['Live', 'Remix', 'Demo'] })
    expect(titles(view.albums)).toEqual(['Meteora', 'Hybrid Theory', 'Greatest Hits'])
    expect(view.total).toBe(3)
    expect(view.kindCounts).toEqual({ Studio: 2, Compilation: 1, Live: 1, Demo: 1 })
    expect(view.hiddenKinds).toEqual(['Live', 'Remix', 'Demo'])
  })

  it('ticking only Studio leaves the studio albums', async () => {
    const view = await open({ hiddenKinds: ['Live', 'Remix', 'DJ-mix', 'Demo', 'Mixtape', 'Soundtrack', 'Compilation', 'Other'] })
    expect(titles(view.albums)).toEqual(['Meteora', 'Hybrid Theory'])
  })

  it('Songs: one row per song and version, the filter names kinds of song', async () => {
    const all = await open({ tab: 'songs' })
    expect(all.albums).toEqual([])
    expect(all.total).toBe(11)
    expect(all.kindCounts).toEqual({ Original: 7, Live: 2, Remix: 1, Demo: 1 })
    const originals = await open({ tab: 'songs', hiddenKinds: ['Live', 'Remix', 'Demo', 'Other version'] })
    expect(originals.total).toBe(7)
    expect(titles(originals.songs)).toEqual(['In the End', 'Numb', 'Crawling', 'Somewhere I Belong', 'Faint', 'One Step Closer', 'Pts.OF.Athrty'])
  })

  it('Songs sort the same four ways', async () => {
    const az = await open({ tab: 'songs', sort: 'az', hiddenKinds: ['Live', 'Remix', 'Demo'] })
    expect(titles(az.songs)).toEqual(['Crawling', 'Faint', 'In the End', 'Numb', 'One Step Closer', 'Pts.OF.Athrty', 'Somewhere I Belong'])
    const newest = await open({ tab: 'songs', sort: 'newest', hiddenKinds: ['Live', 'Remix', 'Demo'] })
    // Meteora (2003) is the newest album holding an original
    expect(newest.songs[0]!.year).toBe('2003')
    const oldest = await open({ tab: 'songs', sort: 'oldest', hiddenKinds: ['Live', 'Remix', 'Demo'] })
    expect(oldest.songs.slice(0, 4).every((s) => s.albumId === RG.HT)).toBe(true)
  })

  it('undated songs go last whichever way the dates sort', async () => {
    const kit = musicKit(linkinParkRoutes())
    expect((await allSongs(kit.catalog, 'newest')).at(-1)!.title).toBe('Lost Track (demo)')
    expect((await allSongs(kit.catalog, 'oldest')).at(-1)!.title).toBe('Lost Track (demo)')
  })
})

describe('browse: paging (ten at a time)', () => {
  const model = bigModel({ albums: 25, songsPerAlbum: 1 })
  const history = loadHistory(createTestDb())
  const page = (offset: number, hiddenKinds: string[] = []) => browse(model, history, { tab: 'albums', sort: 'az', hiddenKinds, offset })

  it('gives ten items and says where the next ten start', () => {
    expect(PAGE_SIZE).toBe(10)
    const first = page(0)
    expect(first.albums).toHaveLength(10)
    expect(first).toMatchObject({ total: 25, hasMore: true, nextOffset: 10 })
  })

  it('adds ten more until all are shown, with no gaps or repeats', () => {
    const seen: string[] = []
    let view = page(0)
    seen.push(...titles(view.albums))
    while (view.hasMore) {
      view = page(view.nextOffset)
      seen.push(...titles(view.albums))
    }
    expect(view).toMatchObject({ nextOffset: 25, hasMore: false })
    expect(view.albums).toHaveLength(5)
    expect(seen).toEqual(titles(page(0).albums).concat(titles(page(10).albums), titles(page(20).albums)))
    expect(new Set(seen).size).toBe(25)
    expect(seen).toEqual([...seen].sort((a, b) => a.localeCompare(b, undefined, { numeric: true })))
  })

  it('stops cleanly at the end and past it', () => {
    expect(page(25)).toMatchObject({ albums: [], total: 25, hasMore: false, nextOffset: 25 })
    expect(page(500)).toMatchObject({ albums: [], hasMore: false, nextOffset: 500 })
  })

  it('a page that ends exactly at the total has nothing more', () => {
    const exactly = browse(bigModel({ albums: 20, songsPerAlbum: 1 }), history, { tab: 'albums', sort: 'az', hiddenKinds: [], offset: 10 })
    expect(exactly).toMatchObject({ hasMore: false, nextOffset: 20, total: 20 })
    expect(exactly.albums).toHaveLength(10)
  })

  it('pages over what the filter leaves, not over everything', () => {
    // every third album is a live one
    const view = page(0, ['Live'])
    expect(view.total).toBe(25 - Math.floor(25 / 3))
    expect(view.albums.every((a: AlbumRow) => a.kind !== 'Live')).toBe(true)
    expect(view.kindCounts.Live).toBe(Math.floor(25 / 3))
  })

  it('songs page the same way', () => {
    const songs = bigModel({ albums: 5, songsPerAlbum: 5 })
    const first = browse(songs, history, { tab: 'songs', sort: 'popular', hiddenKinds: [], offset: 0 })
    expect(first.songs).toHaveLength(10)
    expect(first.total).toBe(25)
    const last = browse(songs, history, { tab: 'songs', sort: 'popular', hiddenKinds: [], offset: 20 })
    expect(last.songs).toHaveLength(5)
    expect((last.songs as SongRow[]).map((s) => s.listens)).toEqual([...last.songs].map((s) => s.listens).sort((a, b) => b - a))
  })
})

/** An artist with many albums built straight from MusicBrainz-shaped data. Every third album is a live one. */
function bigModel(o: { albums: number; songsPerAlbum: number }): ArtistModel {
  const g = emptyGathered({ id: LP, name: 'Big Band', score: 100 })
  for (let a = 0; a < o.albums; a++) {
    const id = anId('7', a + 1)
    const group = {
      id,
      title: `Album ${a + 1}`,
      'primary-type': 'Album',
      'secondary-types': a % 3 === 2 ? ['Live'] : [],
      'first-release-date': `${1990 + a}-01-01`
    }
    const tracks = Array.from({ length: o.songsPerAlbum }, (_, t) => ({
      number: String(t + 1),
      title: `Song ${a + 1}-${t + 1}`,
      recording: { id: anId('8', a * 100 + t + 1), title: `Song ${a + 1}-${t + 1}` }
    }))
    addReleases(g, [{ id: anId('9', a + 1), title: group.title, status: 'Official', date: group['first-release-date'], 'release-group': group, media: [{ position: 1, tracks: tracks.map((t) => ({ ...t, length: 1000 })) }] }])
    g.groupListens[id] = (a * 7919) % 1000
    for (const t of tracks) g.top.push({ recording_mbid: t.recording.id, recording_name: t.title, total_listen_count: Number(t.recording.id.slice(-4)) * 3 })
  }
  return buildModel(g)
}
