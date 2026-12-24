import { describe, expect, it } from 'vitest'
import { LP, REC, RG, anId, insertSongHistory, json, lbPost, musicKit, type Route } from '@test/helpers/music'

const counts = (key: string, entries: Record<string, number>) => Object.entries(entries).map(([id, n]) => ({ [key]: id, total_listen_count: n }))

describe('song page', () => {
  const routes = (): Route[] => [
    { match: `/recording/${REC.NUMB}?fmt=json`, body: json('recording-numb.json') },
    { match: (r) => r.url.includes('/recording?') && r.url.includes(`arid%3A${LP}`), body: json('recordings-same-numb.json') },
    { match: lbPost('recording'), body: counts('recording_mbid', { [REC.NUMB]: 2_000_000, [REC.NUMB_SINGLE]: 620_000, [REC.NUMB_COMP]: 300_000 }) }
  ]

  it('shows the song once, with the plays and first release of all its studio recordings', async () => {
    const { catalog } = musicKit(routes())
    const song = await catalog.song(REC.NUMB)
    expect(song).toMatchObject({
      id: REC.NUMB,
      title: 'Numb',
      kind: 'Original',
      artist: 'Linkin Park',
      artistId: LP,
      lengthMs: 185_000,
      listens: 2_920_000,
      // the single came out before Meteora
      firstReleased: '2003-01-10',
      mark: 'none'
    })
  })

  it('lists the albums it is on, one per album, studio album first and marked original, with covers', async () => {
    const { catalog } = musicKit(routes())
    const song = await catalog.song(REC.NUMB)
    expect(song.albums.map((a) => [a.title, a.type, a.kind, a.year, a.original])).toEqual([
      ['Meteora', 'Album', 'Studio', '2003', true],
      ['Numb', 'Single', 'Studio', '2003', false],
      ['Greatest Hits', 'Album', 'Compilation', '2010', false]
    ])
    expect(song.albums.map((a) => a.coverUrl)).toEqual([RG.ME, RG.SINGLE, RG.COMP].map((id) => `babi-img://music/cover/${id}`))
    expect(song.coverUrl).toBe(`babi-img://music/cover/${RG.ME}`)
  })

  it('sends the page as soon as the recording is known, before the other albums are looked up', async () => {
    const others = Promise.withResolvers<void>()
    const [recording, same, plays] = routes()
    const kit = musicKit([recording!, { ...same!, hold: () => others.promise }, plays!])
    const whole = kit.catalog.song(REC.NUMB)
    await kit.until((e) => e.event === 'music.songProgress')
    const [early] = kit.events.flatMap((e) => (e.event === 'music.songProgress' ? [e.payload] : []))
    expect(early).toMatchObject({ id: REC.NUMB, song: { title: 'Numb', artistId: LP, listens: 0 } })
    // the recording's own albums already; plays are asked for once every recording of the song is known
    expect(early!.song.albums.length).toBeGreaterThan(0)
    expect(kit.log.some((r) => r.method === 'POST')).toBe(false)

    others.resolve()
    expect((await whole).listens).toBe(2_920_000)
  })

  it('finishes a lookup asked without a page (Auto’s) when the person leaves for another page meanwhile', async () => {
    const hold = Promise.withResolvers<void>()
    const [recording, same, plays] = routes()
    const kit = musicKit([{ ...recording!, hold: () => hold.promise }, same!, plays!])
    const page = kit.catalog.openPage()
    const asked = kit.catalog.song(REC.NUMB)
    // The person leaves twice while the recording is still being asked for.
    kit.catalog.openPage()
    kit.catalog.openPage()
    expect(page.aborted).toBe(true)
    hold.resolve()
    expect((await asked).listens).toBe(2_920_000)
  })

  it('leaves out live albums and broadcasts', async () => {
    const { catalog } = musicKit(routes())
    const ids = (await catalog.song(REC.NUMB)).albums.map((a) => a.id)
    expect(ids).not.toContain(RG.LIVE)
    expect(ids).not.toContain(RG.BROADCAST)
  })

  it('asks the plays of every recording that makes up the song, in one call', async () => {
    const { catalog, log } = musicKit(routes())
    await catalog.song(REC.NUMB)
    const posts = log.filter((l) => l.method === 'POST')
    expect(posts).toHaveLength(1)
    // the concert take is another version, not part of this song
    expect(new Set(JSON.parse(posts[0]!.body!).recording_mbids)).toEqual(new Set([REC.NUMB, REC.NUMB_SINGLE, REC.NUMB_COMP]))
  })

  it('marks the albums the song was already downloaded from, and the song itself', async () => {
    const kit = musicKit(routes())
    insertSongHistory(kit.db, REC.NUMB_SINGLE, RG.SINGLE)
    const song = await kit.catalog.song(REC.NUMB)
    expect(song.mark).toBe('downloaded')
    expect(song.albums.map((a) => [a.title, a.downloaded])).toEqual([['Meteora', false], ['Numb', true], ['Greatest Hits', false]])
  })

  it('a live take opened from an old link still shows the albums the song is known from', async () => {
    const live = { ...(json('recording-numb.json') as object), id: REC.NUMB_LIVE, disambiguation: 'live, 2010-11-07: MTV EMA, Madrid' }
    const { catalog } = musicKit([
      { match: `/recording/${REC.NUMB_LIVE}?fmt=json`, body: live },
      { match: (r) => r.url.includes('/recording?'), body: json('recordings-same-numb.json') },
      { match: lbPost('recording'), body: [] }
    ])
    const song = await catalog.song(REC.NUMB_LIVE)
    expect(song.kind).toBe('Live')
    expect(song.albums.map((a) => a.title)).toContain('Meteora')
  })

  it('a song with no known artist skips the look-up of its other recordings', async () => {
    const { catalog, log } = musicKit([
      { match: '/recording/', body: { id: REC.NUMB, title: 'Orphan', releases: [] } },
      { match: lbPost('recording'), body: [] }
    ])
    const song = await catalog.song(REC.NUMB)
    expect(song).toMatchObject({ title: 'Orphan', artist: '', albums: [], coverUrl: null, lengthMs: null })
    expect(log.some((l) => l.url.includes('/recording?'))).toBe(false)
  })

  it('shows the song without plays when ListenBrainz refuses (401, wants a token)', async () => {
    const { catalog } = musicKit([{ match: 'api.listenbrainz.org', status: 401, body: { code: 401 } }, ...routes()])
    const song = await catalog.song(REC.NUMB)
    expect(song).toMatchObject({ title: 'Numb', listens: 0 })
  })

  it('says so when there is no such song', async () => {
    const { catalog } = musicKit([{ match: '/recording/', status: 404, body: {} }])
    await expect(catalog.song(REC.NUMB)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('album page', () => {
  const tracks = [anId('2', 101), anId('2', 102), anId('2', 103), anId('2', 104)]
  const routes = (): Route[] => [
    { match: `/release-group/${RG.ME}?fmt=json`, body: json('release-group-meteora.json') },
    { match: (r) => r.url.includes('/release/'), body: json('release-meteora.json') },
    { match: lbPost('recording'), body: counts('recording_mbid', { [tracks[2]!]: 1_200_000, [tracks[0]!]: 5 }) },
    { match: lbPost('release-group'), body: counts('release_group_mbid', { [RG.ME]: 1_380_000 }) }
  ]

  it('lists the tracks of the earliest official release, in order, with plays and lengths', async () => {
    const { catalog, log } = musicKit(routes())
    const album = await catalog.album(RG.ME)
    expect(album).toMatchObject({ id: RG.ME, title: 'Meteora', artist: 'Linkin Park', artistId: LP, type: 'Album', kind: 'Studio', year: '2003', listens: 1_380_000, coverUrl: `babi-img://music/cover/${RG.ME}` })
    expect(album.tracks.map((t) => [t.position, t.disc, t.number, t.title, t.lengthMs, t.listens])).toEqual([
      [1, 1, '1', 'Foreword', 13_000, 5],
      [2, 1, '2', "Don't Stay", 187_000, 0],
      [3, 1, '3', 'Somewhere I Belong', 213_000, 1_200_000],
      [4, 1, '4', 'Lying From You', 175_000, 0]
    ])
    expect(album.tracks.map((t) => t.recordingId)).toEqual(tracks)
    // not the bootleg that came first, not the later deluxe
    const releaseCalls = log.filter((l) => l.url.includes('/release/'))
    expect(releaseCalls).toHaveLength(1)
    expect(releaseCalls[0]!.url).toContain('/release/33333333-0000-4000-8000-000000000002?')
  })

  it('asks the album\'s own plays while the tracklist comes, so the track plays do not wait for ListenBrainz\'s pace', async () => {
    const { catalog, log } = musicKit(routes())
    await catalog.album(RG.ME)
    const order = log.map((l) => (l.url.includes('/release/') ? 'tracklist' : l.url.split('/').at(-1)!.replace(/\?.*/, '')))
    expect(order.slice(1)).toEqual(['release-group', 'tracklist', 'recording'])
  })

  it('numbers tracks across discs', async () => {
    const twoDiscs = {
      media: [
        { position: 1, tracks: [{ number: '1', title: 'A', length: 1, recording: { id: tracks[0] } }, { number: '2', title: 'B', length: 2, recording: { id: tracks[1] } }] },
        { position: 2, tracks: [{ number: 'A1', title: 'C', length: null, recording: { id: tracks[2] } }] }
      ]
    }
    const { catalog } = musicKit([{ match: '/release/', body: twoDiscs }, ...routes()])
    const album = await catalog.album(RG.ME)
    expect(album.tracks.map((t) => [t.position, t.disc, t.number])).toEqual([[1, 1, '1'], [2, 1, '2'], [3, 2, 'A1']])
    expect(album.tracks[2]!.lengthMs).toBeNull()
  })

  it('marks each downloaded track, and the album partly until every track is', async () => {
    const kit = musicKit(routes())
    expect((await kit.catalog.album(RG.ME)).mark).toBe('none')
    insertSongHistory(kit.db, tracks[2]!, RG.ME)
    const partly = await kit.catalog.album(RG.ME)
    expect(partly.mark).toBe('partly')
    expect(partly.tracks.map((t) => t.mark)).toEqual(['none', 'none', 'downloaded', 'none'])
    for (const id of [tracks[0]!, tracks[1]!, tracks[3]!]) insertSongHistory(kit.db, id, RG.ME)
    expect((await kit.catalog.album(RG.ME)).mark).toBe('downloaded')
  })

  it('an album with no releases at all has an empty track list', async () => {
    const { catalog, log } = musicKit([
      { match: '/release-group/', body: { id: RG.ME, title: 'Ghost', 'primary-type': 'Album', releases: [], 'artist-credit': [] } },
      { match: lbPost('release-group'), body: [] }
    ])
    const album = await catalog.album(RG.ME)
    expect(album).toMatchObject({ title: 'Ghost', tracks: [], mark: 'none', artistId: '' })
    expect(log.some((l) => l.url.includes('/release/'))).toBe(false)
  })

  it('says so when there is no such album', async () => {
    const { catalog } = musicKit([{ match: '/release-group/', status: 404, body: {} }])
    await expect(catalog.album(RG.ME)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
