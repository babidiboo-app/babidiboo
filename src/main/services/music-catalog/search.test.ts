import { describe, expect, it } from 'vitest'
import { leadSection } from './search'
import { LP, REC, RG, anId, insertSongHistory, json, lbPost, musicKit, type Logged, type Route } from '@test/helpers/music'

const scopedRecordings = (req: { url: string }) => req.url.includes('/recording?') && req.url.includes('recording%3A(')
const plainRecordings = (req: { url: string }) => req.url.includes('/recording?') && req.url.includes('recording%3A%22')
const scopedGroups = (req: { url: string }) => req.url.includes('/release-group?') && req.url.includes('releasegroup%3A(')
const plainGroups = (req: { url: string }) => req.url.includes('/release-group?') && req.url.includes('releasegroup%3A%22')
const artistNamed = (name: string, id: string): Route => ({ match: '/artist?', body: { artists: [{ id, name, score: 100, type: 'Person' }] } })
const counts = (key: string, entries: Record<string, number>) => Object.entries(entries).map(([id, n]) => ({ [key]: id, total_listen_count: n }))

/** Search asks MusicBrainz for artists, albums and songs; whatever a test does not care about answers empty. */
const empties: Route[] = [
  { match: '/artist?', body: { artists: [] } },
  { match: (r) => r.url.includes('/release-group?'), body: { 'release-groups': [] } },
  { match: (r) => r.url.includes('/recording?'), body: { recordings: [] } },
  { match: (r) => r.method === 'POST', body: [] }
]

describe('search: artists', () => {
  const routes = (): Route[] => [
    { match: '/artist?', body: json('artist-search-linkin-park.json') },
    {
      match: lbPost('artist'),
      body: counts('artist_mbid', { [LP]: 1_000, [anId('a', 1)]: 90_000, [anId('a', 2)]: 80_000, [anId('a', 3)]: 70_000, [anId('a', 4)]: 60_000, [anId('a', 5)]: 50_000, [anId('a', 6)]: 40_000 })
    },
    ...empties
  ]

  it('puts the artist with exactly that name first, however popular the look-alikes are, and shows five at most', async () => {
    const { catalog } = musicKit(routes())
    const { artists } = await catalog.search('linkin park')
    expect(artists.map((a) => a.name)).toEqual(['Linkin Park', 'Linkin Park Tribute 1', 'Linkin Park Tribute 2', 'Linkin Park Tribute 3', 'Linkin Park Tribute 4'])
    expect(artists[0]).toMatchObject({ id: LP, listens: 1_000, about: 'Group · United States', pictureUrl: `babi-img://music/artist/${LP}`, mark: 'none' })
  })

  it('drops artists whose name has nothing to do with the words typed, and puts a typo look-alike after the rest', async () => {
    const { catalog } = musicKit(routes())
    const { artists } = await catalog.search('linkin park')
    expect(artists.map((a) => a.name)).not.toContain('The Beatles')
    // "Linkin Pork" is a typo away, so it ranks after every name spelled as typed: past the five shown.
    expect(artists.map((a) => a.name)).not.toContain('Linkin Pork')
  })

  it('forgives a typo in the artist name, never in a short one', async () => {
    const { catalog } = musicKit(routes())
    const { artists } = await catalog.search('linkin parc')
    expect(artists[0]).toMatchObject({ id: LP, name: 'Linkin Park' })
    const nums = await musicKit([artistNamed('Nums', anId('d', 9)), ...empties]).catalog.search('numb')
    expect(nums.artists).toEqual([])
  })

  it('finds the artist inside "song artist" text', async () => {
    const { catalog } = musicKit([
      { match: '/artist?', body: { artists: [{ id: anId('d', 1), name: 'The Weeknd', score: 100, type: 'Person' }, { id: anId('b', 1), name: 'The Beatles', score: 90 }] } },
      ...empties
    ])
    const { artists } = await catalog.search('blinding lights weeknd')
    expect(artists.map((a) => a.name)).toEqual(['The Weeknd'])
  })

  it('finds an artist by an alias in another script, and treats it as the artist the query names', async () => {
    const bts = anId('e', 1)
    const { catalog, log } = musicKit([
      { match: '/artist?', body: { artists: [{ id: bts, name: 'BTS', score: 100, type: 'Group', aliases: [{ name: '방탄소년단' }, { name: 'Bangtan Boys' }] }, { id: anId('e', 2), name: 'BTS Fan Choir', score: 60 }] } },
      { match: lbPost('artist'), body: counts('artist_mbid', { [bts]: 50_000 }) },
      { match: '/top-recordings-for-artist/', body: [] },
      ...empties
    ])
    const found = await catalog.search('방탄소년단')
    expect(found.artists.map((a) => a.name)).toEqual(['BTS'])
    expect(found.lead).toBe('artists')
    // The artist's own albums, not whatever else MusicBrainz matched on the Korean words.
    expect(log.some((l) => l.url.includes('/release-group?') && decodeURIComponent(l.url).includes(`arid:${bts}`))).toBe(true)
  })
})

describe('search: songs', () => {
  const numbRoutes = (): Route[] => [
    artistNamed('Linkin Park', LP),
    { match: scopedRecordings, body: json('recordings-numb-linkin-park.json') },
    {
      match: lbPost('recording'),
      body: counts('recording_mbid', { [REC.NUMB]: 2_000_000, [REC.NUMB_SINGLE]: 620_000, [REC.NUMB_LIVE]: 60_000, [REC.NUMB_REMIX]: 100_000 })
    },
    ...empties
  ]

  it('shows one row for the song however many recordings it has, with the plays of all of them', async () => {
    const { catalog } = musicKit(numbRoutes())
    const { songs, needsArtistHint } = await catalog.search('numb linkin park')
    const original = songs[0]!
    expect(original).toMatchObject({ id: REC.NUMB, title: 'Numb', kind: 'Original', versionOf: null, album: 'Meteora', albumId: RG.ME, albumType: 'Album', year: '2003', listens: 2_620_000, artist: 'Linkin Park', artistId: LP })
    expect(original.coverUrl).toBe(`babi-img://music/cover/${RG.ME}`)
    expect(songs.filter((s) => s.kind === 'Original')).toHaveLength(1)
    expect(needsArtistHint).toBe(false)
  })

  it('puts other versions right under the original, most played first, labelled and linked to it', async () => {
    const { catalog } = musicKit(numbRoutes())
    const { songs } = await catalog.search('numb linkin park')
    expect(songs.map((s) => [s.kind, s.id])).toEqual([
      ['Original', REC.NUMB],
      ['Remix', REC.NUMB_REMIX],
      ['Live', REC.NUMB_LIVE]
    ])
    expect(songs.slice(1).every((s) => s.versionOf === REC.NUMB)).toBe(true)
  })

  it('knows a concert take whose only hint is the note, and drops videos, broadcasts, compilations and other artists', async () => {
    const { catalog, log } = musicKit(numbRoutes())
    await catalog.search('numb linkin park')
    const asked = JSON.parse(log.find((l) => l.body?.includes('recording_mbids'))!.body!).recording_mbids as string[]
    // the video, the broadcast-only recording, the compilation-only one and U2's "Numb" never reach the play counts
    expect(new Set(asked)).toEqual(new Set([REC.NUMB, REC.NUMB_SINGLE, REC.NUMB_LIVE, REC.NUMB_REMIX]))
  })

  it('puts the version the user typed above the original', async () => {
    const { catalog } = musicKit(numbRoutes())
    const { songs } = await catalog.search('numb linkin park live')
    expect(songs.map((s) => s.kind)).toEqual(['Live', 'Original', 'Remix'])
  })

  it('on a bare title searches that exact title only, and asks for the artist', async () => {
    const { catalog, log } = musicKit([
      { match: plainRecordings, body: json('recordings-blinding-lights.json') },
      { match: lbPost('recording'), body: counts('recording_mbid', { [anId('e', 1)]: 10_000, [anId('e', 2)]: 900_000_000 }) },
      ...empties
    ])
    const { songs, needsArtistHint } = await catalog.search('blinding lights')
    expect(songs.map((s) => s.artist)).toEqual(['The Weeknd', 'Some Cover Band'])
    expect(needsArtistHint).toBe(true)
    // no artist can be in the words, so the "title + artist" lookup would only be a wasted request
    expect(log.filter((l) => l.url.includes('/recording?'))).toHaveLength(1)
  })

  it('with an artist in the words, tries "title + artist" first and falls back to the exact title', async () => {
    const { catalog, log } = musicKit([
      artistNamed('The Weeknd', anId('d', 1)),
      { match: scopedRecordings, body: { recordings: [] } },
      { match: plainRecordings, body: json('recordings-blinding-lights.json') },
      { match: lbPost('recording'), body: counts('recording_mbid', { [anId('e', 1)]: 10_000, [anId('e', 2)]: 900_000_000 }) },
      ...empties
    ])
    const { songs, needsArtistHint } = await catalog.search('blinding lights weeknd')
    expect(songs.map((s) => s.artist)).toEqual(['The Weeknd', 'Some Cover Band'])
    expect(needsArtistHint).toBe(true)
    expect(log.filter((l) => l.url.includes('/recording?'))).toHaveLength(2)
  })

  it('finds a song by an artist typed under an alias in another script, the title before or after the name', async () => {
    const takeuchi = anId('f', 1)
    const original = anId('f', 2)
    const cover = anId('f', 3)
    const recording = (id: string, credit: string, artistId: string) => ({
      id,
      title: 'Plastic Love',
      'artist-credit': [{ name: credit, artist: { id: artistId, name: credit } }],
      releases: [{ id: anId('f', 9), title: 'Variety', status: 'Official', date: '1984-04-25', 'release-group': { id: anId('f', 8), title: 'Variety', 'primary-type': 'Album' } }]
    })
    for (const query of ['mariya takeuchi plastic love', 'plastic love mariya takeuchi']) {
      const { catalog, log } = musicKit([
        { match: '/artist?', body: { artists: [{ id: takeuchi, name: '竹内まりや', score: 100, type: 'Person', aliases: [{ name: 'Mariya Takeuchi' }, { name: 'Maria Takeuchi' }] }] } },
        // Her own recording is credited in Japanese; the cover is what the words alone find.
        { match: scopedRecordings, body: { recordings: [recording(original, '竹内まりや', takeuchi)] } },
        { match: plainRecordings, body: { recordings: [recording(cover, 'Friday Night Plans', anId('f', 4))] } },
        ...empties
      ])
      const { songs, needsArtistHint } = await catalog.search(query)
      expect(songs.map((s) => s.id)).toEqual([original])
      expect(needsArtistHint).toBe(false)
      // Scoped by her id, not her name: MusicBrainz knows her credit as "竹内まりや".
      expect(log.some((l) => scopedRecordings(l) && decodeURIComponent(l.url).includes(`arid:(${takeuchi})`))).toBe(true)
    }
  })

  it('still forgives a typo in the alias', async () => {
    const takeuchi = anId('f', 1)
    const { catalog, log } = musicKit([
      { match: '/artist?', body: { artists: [{ id: takeuchi, name: '竹内まりや', score: 100, type: 'Person', aliases: [{ name: 'Mariya Takeuchi' }] }] } },
      ...empties
    ])
    await catalog.search('mariya takeuchy plastic love')
    expect(log.some((l) => scopedRecordings(l) && decodeURIComponent(l.url).includes(`arid:(${takeuchi})`))).toBe(true)
  })

  it('with no recordings found, there is nothing to rank', async () => {
    const { catalog, log } = musicKit(empties)
    const result = await catalog.search('zzzz')
    expect(result.songs).toEqual([])
    expect(log.some((l) => l.body?.includes('recording_mbids'))).toBe(false)
  })

  it('shows a Downloaded mark on a song the app downloaded', async () => {
    const kit = musicKit(numbRoutes())
    insertSongHistory(kit.db, REC.NUMB_SINGLE, RG.SINGLE)
    const { songs } = await kit.catalog.search('numb linkin park')
    expect(songs.map((s) => s.mark)).toEqual(['none', 'none', 'none'])
    insertSongHistory(kit.db, REC.NUMB, RG.ME)
    expect((await kit.catalog.search('numb linkin park')).songs[0]!.mark).toBe('downloaded')
  })

  it('asks again with fuzzy words when nothing found is what was typed', async () => {
    const queen = anId('d', 7)
    const rhapsody = {
      recordings: [
        {
          id: anId('f', 7),
          title: 'Bohemian Rhapsody',
          'artist-credit': [{ name: 'Queen', artist: { id: queen, name: 'Queen' } }],
          releases: [{ id: anId('f', 97), title: 'A Night at the Opera', status: 'Official', date: '1975', 'release-group': { id: anId('f', 87), title: 'A Night at the Opera', 'primary-type': 'Album' } }]
        }
      ]
    }
    const fuzzy = (req: { url: string }) => req.url.includes('/recording?') && req.url.includes('~')
    const { catalog, log } = musicKit([{ match: fuzzy, body: rhapsody }, ...empties])
    const { songs } = await catalog.search('bohemian rapsody')
    expect(songs[0]).toMatchObject({ title: 'Bohemian Rhapsody', artist: 'Queen' })
    expect(log.filter((l) => l.url.includes('/recording?')).map((l) => decodeURIComponent(l.url).includes('~'))).toEqual([false, true])
  })
})

describe('search: albums', () => {
  it('keeps albums whose title and artist are both in the query, most played first', async () => {
    const { catalog, log } = musicKit([
      artistNamed('The Weeknd', anId('d', 1)),
      { match: scopedGroups, body: json('release-groups-after-hours.json') },
      { match: lbPost('release-group'), body: counts('release_group_mbid', { [anId('5', 1)]: 5_000_000, [anId('5', 3)]: 1_000_000, [anId('5', 2)]: 9_999_999 }) },
      ...empties
    ])
    const { albums } = await catalog.search('after hours weeknd')
    // "Romantic After Hours" is by a band called After Hours: nothing of the query is left for its title
    expect(albums.map((a) => a.title)).toEqual(['After Hours', 'After Hours (Deluxe)'])
    expect(albums[0]).toMatchObject({ artist: 'The Weeknd', type: 'Album', kind: 'Studio', year: '2020', listens: 5_000_000, coverUrl: `babi-img://music/cover/${anId('5', 1)}` })
    expect(log.filter((l) => l.url.includes('/release-group?'))).toHaveLength(1)
  })

  it('asks for the exact title or everything by an artist with that name, and only that, when no artist is in the words', async () => {
    const { catalog, log } = musicKit([
      { match: plainGroups, body: json('release-groups-rosalia.json') },
      { match: lbPost('release-group'), body: counts('release_group_mbid', { [anId('6', 1)]: 100, [anId('6', 2)]: 3_000, [anId('6', 3)]: 2_000 }) },
      ...empties
    ])
    const { albums } = await catalog.search('rosalia')
    expect(albums.map((a) => [a.title, a.year])).toEqual([['Motomami', '2022'], ['El mal querer', '2018'], ['Los Ángeles', '2017']])
    expect(log.filter((l) => l.url.includes('/release-group?'))).toHaveLength(1)
  })

  it('falls back to the exact title when "title + artist" matches nothing', async () => {
    const { catalog, log } = musicKit([
      artistNamed('Rosalía', anId('d', 2)),
      { match: scopedGroups, body: { 'release-groups': [] } },
      { match: plainGroups, body: json('release-groups-rosalia.json') },
      { match: lbPost('release-group'), body: counts('release_group_mbid', { [anId('6', 1)]: 100 }) },
      ...empties
    ])
    const { albums } = await catalog.search('motomami rosalia')
    expect(albums.length).toBeGreaterThan(0)
    expect(log.filter((l) => l.url.includes('/release-group?'))).toHaveLength(2)
  })

  it('marks an album partly once something from it was downloaded (no track list here to compare)', async () => {
    const kit = musicKit([
      artistNamed('The Weeknd', anId('d', 1)),
      { match: scopedGroups, body: json('release-groups-after-hours.json') },
      { match: lbPost('release-group'), body: counts('release_group_mbid', { [anId('5', 1)]: 5 }) },
      ...empties
    ])
    insertSongHistory(kit.db, anId('2', 99), anId('5', 1))
    const { albums } = await kit.catalog.search('after hours weeknd')
    expect(albums.find((a) => a.id === anId('5', 1))!.mark).toBe('partly')
    expect(albums.find((a) => a.id === anId('5', 3))!.mark).toBe('none')
  })
})

describe('search: the query', () => {
  it('is trimmed and tidied before it is sent', async () => {
    const { catalog, log } = musicKit(empties)
    const result = await catalog.search('   numb    linkin  park ')
    expect(result.query).toBe('numb linkin park')
    expect(log.some((l) => decodeURIComponent(l.url).includes('numb linkin park'))).toBe(true)
  })

  it('escapes search syntax so words stay words', async () => {
    const { catalog, log } = musicKit(empties)
    await catalog.search('AC/DC: (back) "in" black')
    const artistUrl = log.find((l) => l.url.includes('/artist?'))!.url
    expect(decodeURIComponent(artistUrl.split('query=')[1]!)).toBe('AC\\/DC\\: \\(back\\) \\"in\\" black')
  })

  it('is cut at 200 characters', async () => {
    const { catalog } = musicKit(empties)
    expect((await catalog.search('a'.repeat(500))).query).toHaveLength(200)
  })

  it('an empty query asks nothing', async () => {
    const { catalog, log } = musicKit([])
    expect(await catalog.search('   ')).toEqual({ query: '', songs: [], albums: [], artists: [], needsArtistHint: false, lead: 'songs' })
    expect(log).toHaveLength(0)
  })

  it('answers the same search from disk the second time, and asks again after a day', async () => {
    const kit = musicKit(empties)
    await kit.catalog.search('rosalia')
    const asked = kit.log.length
    await kit.catalog.search('rosalia')
    expect(kit.log).toHaveLength(asked)
    kit.clock.advance(24 * 3600 * 1000)
    await kit.catalog.search('rosalia')
    expect(kit.log).toHaveLength(asked * 2)
  })

  it('a service that is down fails the search instead of showing a half-empty page', async () => {
    const { catalog } = musicKit([{ match: 'musicbrainz.org', status: 503 }, ...empties])
    await expect(catalog.search('numb')).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
  })
})

/** What MusicBrainz's loose text match hands back for "linkin park": songs merely named after the band. */
const lookalikeRecordings = {
  recordings: [
    { name: '26 Lettaz in da Alphabet', artist: 'Dj Lettaz' },
    { name: "You Ain't Gotsta Gotsta", artist: 'Gotsta Crew' },
    { name: 'Linkin Park (medley)', artist: 'Some Orchestra' }
  ].map(({ name, artist }, i) => ({
    id: anId('f', i + 1),
    title: name,
    'artist-credit': [{ name: artist, artist: { id: anId('d', 50 + i), name: artist } }],
    releases: [{ id: anId('f', 90 + i), title: 'Songs', status: 'Official', date: '2009', 'release-group': { id: anId('f', 80 + i), title: 'Songs', 'primary-type': 'Album' } }]
  }))
}
const byId = (req: { url: string }) => req.url.includes('/recording?') && decodeURIComponent(req.url).includes('rid:(')
const byArtist = (req: { url: string }) => req.url.includes('/release-group?') && decodeURIComponent(req.url).includes(`arid:${LP}`)
const mbCalls = (log: Logged[]) => log.filter((l) => l.host === 'musicbrainz.org')

describe('search: the artist is what was typed', () => {
  const linkinParkRoutes = (): Route[] => [
    { match: '/artist?', body: json('artist-search-linkin-park.json') },
    { match: lbPost('artist'), body: counts('artist_mbid', { [LP]: 68_434_359, [anId('a', 1)]: 90_000, [anId('a', 2)]: 80_000 }) },
    { match: `/popularity/top-recordings-for-artist/${LP}`, body: json('search-lb-top-recordings-linkin-park.json') },
    { match: byId, body: json('search-recordings-by-id-linkin-park.json') },
    { match: byArtist, body: json('search-release-groups-linkin-park.json') },
    { match: lbPost('release-group'), body: json('search-lb-release-group-popularity-linkin-park.json') },
    // what the loose text search would have said: if the artist path asked for it, the songs below would be wrong
    { match: plainRecordings, body: lookalikeRecordings },
    { match: lbPost('recording'), body: counts('recording_mbid', { [anId('f', 1)]: 13_400, [anId('f', 2)]: 3_500, [anId('f', 3)]: 128 }) },
    ...empties
  ]

  it('opens on the artist, then its most played songs: the hits lead, nothing merely named after the band', async () => {
    const { catalog } = musicKit(linkinParkRoutes())
    const result = await catalog.search('Linkin Park')
    expect(result.lead).toBe('artists')
    expect(result.artists[0]).toMatchObject({ id: LP, name: 'Linkin Park', listens: 68_434_359 })
    expect(result.songs.map((s) => s.title)).toEqual(['In the End', 'Numb', 'Faint', 'What I’ve Done', 'Breaking the Habit', 'One Step Closer', 'Somewhere I Belong', 'Papercut', 'Crawling', 'Leave Out All the Rest'])
    expect(result.songs[0]).toMatchObject({ listens: 2_907_326, artist: 'Linkin Park', artistId: LP, kind: 'Original', versionOf: null })
    expect(result.songs.find((s) => s.title === 'Numb')).toMatchObject({ album: 'Meteora', year: '2003' })
    expect(result.needsArtistHint).toBe(false)
  })

  it('opens on the artist when its name is typed with a typo', async () => {
    const result = await musicKit(linkinParkRoutes()).catalog.search('linkin parc')
    expect(result.lead).toBe('artists')
    expect(result.artists[0]).toMatchObject({ id: LP, name: 'Linkin Park' })
  })

  it('lists the artist’s own albums and EPs, most played first', async () => {
    const { albums } = await musicKit(linkinParkRoutes()).catalog.search('linkin park')
    expect(albums.map((a) => [a.title, a.listens])).toEqual([
      ['Hybrid Theory', 18_863_401],
      ['Meteora', 17_801_504],
      ['Minutes to Midnight', 14_534_213],
      ['A Thousand Suns', 8_010_048],
      ['Living Things', 4_931_796]
    ])
    expect(albums[0]).toMatchObject({ type: 'Album', kind: 'Studio', year: '2000', artist: 'Linkin Park', artistId: LP })
  })

  it('asks MusicBrainz three times for an artist (artist, albums, songs by id), never for a title match, under one request a second', async () => {
    const { catalog, log } = musicKit(linkinParkRoutes())
    await catalog.search('linkin park')
    const mb = mbCalls(log)
    expect(mb.map((l) => (l.url.includes('/artist?') ? 'artist' : l.url.includes('/release-group?') ? 'albums' : byId(l) ? 'songs by id' : 'other'))).toEqual(['artist', 'albums', 'songs by id'])
    expect(mb.slice(1).every((l, i) => l.at - mb[i]!.at >= 1000)).toBe(true)
    // the songs of the artist come from ListenBrainz in one call: no per-song play count request
    expect(log.some((l) => l.body?.includes('recording_mbids'))).toBe(false)
  })

  it('answers an artist search from the cache the second time without a request', async () => {
    const kit = musicKit(linkinParkRoutes())
    await kit.catalog.search('linkin park')
    const asked = kit.log.length
    const again = await kit.catalog.search('  linkin   park ')
    expect(again.lead).toBe('artists')
    expect(kit.log).toHaveLength(asked)
  })

  it('treats an artist nobody plays as a look-alike: the album of that name comes first', async () => {
    const HT_ARTIST = '544cbe31-9a92-4175-a0b6-f208322d21df'
    const { catalog, log } = musicKit([
      { match: '/artist?', body: json('search-artists-hybrid-theory.json') },
      { match: lbPost('artist'), body: counts('artist_mbid', { [HT_ARTIST]: 488, [LP]: 68_434_359 }) },
      { match: plainGroups, body: json('search-release-groups-linkin-park.json') },
      { match: lbPost('release-group'), body: json('search-lb-release-group-popularity-linkin-park.json') },
      ...empties
    ])
    const result = await catalog.search('hybrid theory')
    expect(result.lead).toBe('albums')
    // the exact title first (the album, then the 1999 EP), then the rest by plays
    expect(result.albums.map((a) => [a.title, a.type])).toEqual([['Hybrid Theory', 'Album'], ['Hybrid Theory', 'EP'], ['Meteora', 'Album'], ['Minutes to Midnight', 'Album'], ['A Thousand Suns', 'Album']])
    expect(result.artists.map((a) => a.name)).toEqual(['Hybrid Theory', 'Hybrid Theory', 'Hybrid Theory', 'Hybrid Theory', 'Projekt: Hybrid Theory'].slice(0, result.artists.length))
    // artist, albums, songs: nothing scoped, no per-artist lookups
    expect(mbCalls(log)).toHaveLength(3)
  })

  it('leads with the song for "song artist", with an exact title match and the artist in the words', async () => {
    const { catalog } = musicKit([
      { match: '/artist?', body: json('search-artists-numb-linkin-park.json') },
      { match: lbPost('artist'), body: counts('artist_mbid', { [LP]: 68_434_359 }) },
      { match: scopedRecordings, body: json('recordings-numb-linkin-park.json') },
      { match: lbPost('recording'), body: counts('recording_mbid', { [REC.NUMB]: 2_000_000, [REC.NUMB_SINGLE]: 620_000 }) },
      ...empties
    ])
    const result = await catalog.search('numb linkin park')
    expect(result.lead).toBe('songs')
    expect(result.songs[0]).toMatchObject({ id: REC.NUMB, title: 'Numb' })
  })

  it('when ListenBrainz refuses the top songs (401, wants a token), ranks the artist’s own official recordings by their plays', async () => {
    const refused = { code: 401, error: 'Due to bad actors and AI scrapers causing undue traffic on our sites, you need to provide an Auth token for this endpoint. Sorry for this mess.' }
    const byArtistSongs = (req: { url: string }) => req.url.includes('/recording?') && decodeURIComponent(req.url).includes(`arid:${LP} AND status:official`)
    const { catalog, log } = musicKit([
      { match: `/popularity/top-recordings-for-artist/${LP}`, status: 401, body: refused },
      { match: byArtistSongs, body: json('search-recordings-by-id-linkin-park.json') },
      { match: lbPost('recording'), body: counts('recording_mbid', { '352dd518-23cd-4c5a-9551-ba02097b177b': 2_600_000, '9d70086c-5d7a-4e7f-b1ed-c53c4b11310f': 2_900_000 }) },
      ...linkinParkRoutes()
    ])
    const result = await catalog.search('linkin park')
    expect(result.lead).toBe('artists')
    expect(result.songs.slice(0, 2).map((s) => [s.title, s.listens])).toEqual([['In the End', 2_900_000], ['Numb', 2_600_000]])
    expect(result.albums[0]).toMatchObject({ title: 'Hybrid Theory' })
    // never the loose title match: it holds songs merely named after the band
    expect(log.some((l) => plainRecordings(l as never))).toBe(false)
  })

  it('shows the artist without plays when ListenBrainz refuses every call', async () => {
    const { catalog } = musicKit([{ match: 'api.listenbrainz.org', status: 401, body: { code: 401 } }, ...linkinParkRoutes()])
    const result = await catalog.search('linkin park numb')
    expect(result.artists[0]).toMatchObject({ id: LP, listens: 0 })
  })
})

describe('search: what leads', () => {
  const artist = (name: string, listens: number) => ({ id: anId('a', 1), name, about: '', listens, pictureUrl: null, mark: 'none' as const })
  const album = (title: string, artistName: string, listens: number) => ({ id: anId('5', 1), title, artist: artistName, artistId: LP, type: 'Album', kind: 'Studio' as const, year: '2000', listens, coverUrl: null, mark: 'none' as const })
  const song = (title: string, artistName: string, listens: number) => ({ id: anId('2', 1), title, artist: artistName, artistId: LP, album: 'x', albumId: RG.ME, albumType: 'Album', year: '2000', lengthMs: null, listens, coverUrl: null, kind: 'Original' as const, versionOf: null, mark: 'none' as const })

  it('is the most played exact answer; the artist wins a tie', () => {
    expect(leadSection('hybrid theory', { artists: [artist('Hybrid Theory', 488)], albums: [album('Hybrid Theory', 'Linkin Park', 18_000_000)], songs: [] })).toBe('albums')
    expect(leadSection('numb', { artists: [artist('Numb', 90)], albums: [], songs: [song('Numb', 'Linkin Park', 2_000_000)] })).toBe('songs')
    expect(leadSection('rosalia', { artists: [artist('Rosalía', 300_000)], albums: [album('Motomami', 'Rosalía', 300_000)], songs: [] })).toBe('artists')
  })

  it('is songs when nothing matches exactly, else the first list that has rows', () => {
    expect(leadSection('numb', { artists: [artist('Numbers', 5)], albums: [album('Number One', 'X', 5)], songs: [song('Numbness', 'X', 5)] })).toBe('songs')
    expect(leadSection('numb', { artists: [artist('Numbers', 5)], albums: [album('Number One', 'X', 5)], songs: [] })).toBe('albums')
    expect(leadSection('numb', { artists: [artist('Numbers', 5)], albums: [], songs: [] })).toBe('artists')
  })

  it('takes "and", "et" or "&" for one another in an exact answer', () => {
    expect(leadSection('pride and prejudice', { artists: [artist('Pride', 9_000_000)], albums: [album('Pride & Prejudice', 'Dario Marianelli', 50_000)], songs: [] })).toBe('albums')
    expect(leadSection('simon et garfunkel', { artists: [artist('Simon & Garfunkel', 900_000)], albums: [album('Bookends', 'Simon & Garfunkel', 50_000)], songs: [] })).toBe('artists')
  })
})

describe('search: sections arrive one by one', () => {
  it('asks MusicBrainz for the songs while ListenBrainz still counts the artists, and shows each section as it lands', async () => {
    const plays = Promise.withResolvers<void>()
    const kit = musicKit([
      artistNamed('Linkin Park', LP),
      { match: lbPost('artist'), hold: () => plays.promise, body: counts('artist_mbid', { [LP]: 1_000 }) },
      { match: scopedRecordings, body: json('recordings-numb-linkin-park.json') },
      { match: lbPost('recording'), body: counts('recording_mbid', { [REC.NUMB]: 2_000_000 }) },
      ...empties
    ])
    const answer = kit.catalog.search('numb linkin park')
    // No artist is called "numb linkin park": its songs are asked for while the artists' plays are still out.
    for (let i = 0; i < 100 && !kit.log.some(scopedRecordings); i++) await new Promise((r) => setTimeout(r, 0))
    expect(kit.log.some(scopedRecordings)).toBe(true)
    expect(kit.log.some((r) => r.method === 'POST' && r.url.includes('artist'))).toBe(true)

    plays.resolve()
    const { songs, artists } = await answer
    expect(songs[0]).toMatchObject({ id: REC.NUMB, title: 'Numb' })
    expect(artists.map((a) => a.name)).toEqual(['Linkin Park'])
    const shown = kit.events.flatMap((e) => (e.event === 'music.searchProgress' ? [e.payload] : []))
    expect(shown.every((p) => p.query === 'numb linkin park')).toBe(true)
    expect(shown.some((p) => p.result.songs.length > 0)).toBe(true)
    expect(shown.some((p) => p.result.artists.length > 0)).toBe(true)
  })

  it('for an artist named exactly, still counts its plays before choosing what to look up', async () => {
    const plays = Promise.withResolvers<void>()
    const kit = musicKit([artistNamed('Linkin Park', LP), { match: lbPost('artist'), hold: () => plays.promise, body: counts('artist_mbid', { [LP]: 1_000 }) }, ...empties])
    const answer = kit.catalog.search('linkin park')
    for (let i = 0; i < 100 && !kit.log.some((r) => r.method === 'POST'); i++) await new Promise((r) => setTimeout(r, 0))
    expect(kit.log.some((r) => r.method === 'POST')).toBe(true)
    // Nothing but the artist lookup and its plays until those plays are in.
    expect(kit.log.filter((r) => !r.url.includes('/artist?') && r.method !== 'POST')).toEqual([])
    plays.resolve()
    expect((await answer).artists.map((a) => a.name)).toEqual(['Linkin Park'])
  })
})
