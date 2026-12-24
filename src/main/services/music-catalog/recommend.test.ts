import { describe, expect, it } from 'vitest'
import type { AlbumRow } from '@shared/types'
import { anId, insertSongHistory, lbPost, musicKit, type Route } from '@test/helpers/music'
import { mergeSimilar, pickAlbums, popularRows, seedArtists, type AlbumSeed } from './recommend'

const VARIOUS = '89ad4ac3-39f7-470e-963a-56509c546377'
const X = anId('a', 1)
const Y = anId('a', 2)
const S1 = anId('b', 1)
const S2 = anId('b', 2)
const S3 = anId('b', 3)
const A1 = anId('c', 1)
const A2 = anId('c', 2)
const A3 = anId('c', 3)

const row = (id: string, over: Partial<AlbumRow> = {}): AlbumRow => ({
  id,
  title: id,
  artist: '',
  artistId: '',
  type: 'Album',
  kind: 'Studio',
  year: '',
  listens: 0,
  coverUrl: null,
  mark: 'none',
  ...over
})

describe('seedArtists', () => {
  it('ranks the artists by songs downloaded, then by the newest download, and leaves out Various Artists', () => {
    const albums: AlbumSeed[] = [
      { albumId: 'a', songs: 1, last: 9 },
      { albumId: 'b', songs: 2, last: 5 },
      { albumId: 'c', songs: 5, last: 8 },
      { albumId: 'd', songs: 1, last: 7 },
      { albumId: 'e', songs: 1, last: 1 }
    ]
    const artistOf = new Map([
      ['a', 'one'],
      ['b', 'two'],
      ['c', VARIOUS],
      ['d', 'one'],
      ['e', 'three']
    ])
    expect(seedArtists(albums, artistOf)).toEqual(['one', 'two', 'three'])
    expect(seedArtists(albums, artistOf, 1)).toEqual(['one'])
  })
})

describe('mergeSimilar', () => {
  const a = (id: string, score: number) => ({ artist_mbid: id, name: id, score })
  it('puts an artist several seeds share first, then each seed’s best in turn, without the seeds', () => {
    const merged = mergeSimilar([[a('s1', 10), a('y', 9), a('s2', 5)], [a('s3', 2), a('s2', 8)]], new Set(['x', 'y']))
    expect(merged.map((m) => m.artist_mbid)).toEqual(['s2', 's1', 's3'])
  })

  it('drops lines with no id or name, Various Artists, and stops at the limit', () => {
    const merged = mergeSimilar([[a('s1', 3), { name: 'nameless', score: 9 }, { artist_mbid: 'z', score: 8 }, a(VARIOUS, 7), a('s2', 2), a('s3', 1)]], new Set(), 2)
    expect(merged.map((m) => m.artist_mbid)).toEqual(['s1', 's2'])
  })
})

describe('pickAlbums', () => {
  it('takes each artist’s first album, then each one’s second, skipping the albums asked to skip', () => {
    const picked = pickAlbums([[row('a1'), row('a2'), row('a3')], undefined, [row('b1'), row('b2'), row('b3')], [row('a2')]], new Set(['a1']))
    expect(picked.map((r) => r.id)).toEqual(['a2', 'b1', 'a3', 'b2'])
  })
})

describe('popularRows', () => {
  it('lists each album once, marks the downloaded ones, and keeps artists with an id', () => {
    const history = { recordings: new Set(['r']), byAlbum: new Map([[A2, new Set(['r'])]]) }
    const { albums, artists } = popularRows(
      [
        { release_group_mbid: A1, release_group_name: 'One', artist_name: 'X', artist_mbids: [X], listen_count: 50 },
        { release_group_mbid: A1, release_group_name: 'One', artist_name: 'X', artist_mbids: [X], listen_count: 40 },
        { release_group_mbid: A2, release_group_name: 'Two', artist_name: 'Y', listen_count: 30 },
        { release_group_name: 'No id' }
      ],
      [{ artist_mbid: X, artist_name: 'X', listen_count: 9 }, { artist_name: 'No id' }],
      history
    )
    expect(albums.map((r) => [r.id, r.listens, r.mark])).toEqual([
      [A1, 50, 'none'],
      [A2, 30, 'partly']
    ])
    expect(albums[0]).toMatchObject({ artist: 'X', artistId: X, coverUrl: `babi-img://music/cover/${A1}` })
    expect(artists).toEqual([{ id: X, name: 'X', about: '', listens: 9, pictureUrl: `babi-img://music/artist/${X}`, mark: 'none' }])
  })
})

describe('recommended (the Music tab before any search)', () => {
  const credit = (id: string) => [{ name: id, artist: { id, name: id } }]
  const group = (id: string, artist: string) => ({ id, title: `Album ${id}`, 'primary-type': 'Album', 'first-release-date': '2020-01-01', 'artist-credit': credit(artist) })
  const similar = (...pairs: [string, number][]) => pairs.map(([id, score]) => ({ artist_mbid: id, name: `Artist ${id}`, score, type: 'Group' }))
  const G = (artist: string, n: number) => anId(artist === S1 ? '1' : artist === S2 ? '2' : '3', n)
  const listens: Record<string, number> = { [G(S2, 1)]: 100, [G(S2, 2)]: 50, [G(S2, 3)]: 10, [G(S1, 1)]: 30, [G(S1, 2)]: 20 }

  const historyRoutes = (): Route[] => [
    { match: `/release-group/${A1}?`, body: group(A1, X) },
    { match: `/release-group/${A2}?`, body: group(A2, Y) },
    { match: `/release-group/${A3}?`, body: group(A3, VARIOUS) },
    { match: `artist_mbids=${X}&`, body: similar([S1, 10], [Y, 9], [S2, 5]) },
    { match: `artist_mbids=${Y}&`, body: similar([S3, 2], [S2, 8]) },
    { match: `arid%3A${S1}`, body: { 'release-groups': [group(G(S1, 2), S1), group(G(S1, 1), S1)] } },
    { match: `arid%3A${S2}`, body: { 'release-groups': [group(G(S2, 3), S2), group(G(S2, 1), S2), group(G(S2, 2), S2)] } },
    { match: `arid%3A${S3}`, body: { 'release-groups': [] } },
    {
      match: lbPost('release-group'),
      body: Object.entries(listens).map(([release_group_mbid, total_listen_count]) => ({ release_group_mbid, total_listen_count }))
    }
  ]
  const fill = (db: Parameters<typeof insertSongHistory>[0]) => {
    insertSongHistory(db, anId('d', 1), A1)
    insertSongHistory(db, anId('d', 2), A1)
    insertSongHistory(db, anId('d', 3), A3)
    insertSongHistory(db, anId('d', 4), A2)
  }

  it('finds the artists of the latest albums, their similar artists, and those artists’ most played albums', async () => {
    const kit = musicKit(historyRoutes())
    fill(kit.db)
    const got = await kit.catalog.recommended()
    expect(got.basis).toBe('history')
    expect(got.complete).toBe(true)
    expect(got.artists.map((a) => [a.id, a.name, a.about])).toEqual([
      [S2, `Artist ${S2}`, 'Group'],
      [S1, `Artist ${S1}`, 'Group'],
      [S3, `Artist ${S3}`, 'Group']
    ])
    expect(got.albums.map((a) => a.id)).toEqual([G(S2, 1), G(S1, 1), G(S2, 2), G(S1, 2)])
    expect(got.albums[0]).toMatchObject({ listens: 100, mark: 'none', artistId: S2 })
    // Various Artists is never a seed; each seed is asked about once.
    expect(kit.log.filter((l) => l.host === 'labs.api.listenbrainz.org').map((l) => new URL(l.url).searchParams.get('artist_mbids'))).toEqual([X, Y])
  })

  it('shows the similar artists first, then the albums as each artist’s answer comes', async () => {
    const kit = musicKit(historyRoutes())
    fill(kit.db)
    await kit.catalog.recommended()
    const partials = kit.events.flatMap((e) => (e.event === 'music.recommendedProgress' ? [e.payload] : []))
    expect(partials[0]).toMatchObject({ basis: 'history', albums: [], complete: false })
    expect(partials[0]!.artists).toHaveLength(3)
    expect(partials).toHaveLength(4)
    expect(partials.every((p) => !p.complete)).toBe(true)
  })

  it('goes on without a seed ListenBrainz cannot answer', async () => {
    const routes = historyRoutes()
    routes[3] = { match: `artist_mbids=${X}&`, status: 400, body: { error: 'bad' } }
    const kit = musicKit(routes)
    fill(kit.db)
    const got = await kit.catalog.recommended()
    expect(got.artists.map((a) => a.id)).toEqual([S2, S3])
  })

  const popularRoutes: Route[] = [
    {
      match: '/stats/sitewide/release-groups?range=week&count=60',
      body: { payload: { release_groups: [{ release_group_mbid: A1, release_group_name: 'One', artist_name: 'X', artist_mbids: [X], listen_count: 5 }] } }
    },
    { match: '/stats/sitewide/artists?range=week&count=20', body: { payload: { artists: [{ artist_mbid: X, artist_name: 'X', listen_count: 7 }] } } }
  ]

  it('shows what people play this week when no song was downloaded', async () => {
    const kit = musicKit(popularRoutes)
    const got = await kit.catalog.recommended()
    expect(got).toMatchObject({ basis: 'popular', complete: true, albums: [{ id: A1, title: 'One' }], artists: [{ id: X, name: 'X' }] })
    expect(kit.log.map((l) => l.host)).toEqual(['api.listenbrainz.org', 'api.listenbrainz.org'])
  })

  it('falls back to what people play when no similar artist is known', async () => {
    const routes = historyRoutes()
    routes[3] = { match: `artist_mbids=${X}&`, body: [] }
    routes[4] = { match: `artist_mbids=${Y}&`, body: [] }
    const kit = musicKit([...routes, ...popularRoutes])
    fill(kit.db)
    const got = await kit.catalog.recommended()
    expect(got.basis).toBe('popular')
  })

  it('lists an artist page’s similar artists, without the artist, from the request the tab makes', async () => {
    const kit = musicKit(historyRoutes())
    const got = await kit.catalog.similarArtists(X)
    expect(got.map((a) => a.id)).toEqual([S1, Y, S2])
    expect(kit.log.map((l) => l.host)).toEqual(['labs.api.listenbrainz.org'])
  })

  it('gives an album page the albums of its artist’s similar artists, downloaded ones marked, not left out', async () => {
    const routes = historyRoutes()
    routes[3] = { match: `artist_mbids=${X}&`, body: similar([S1, 10], [X, 9], [S2, 5]) }
    const kit = musicKit(routes)
    insertSongHistory(kit.db, anId('d', 1), G(S2, 1))
    const got = await kit.catalog.albumsLike(X)
    expect(got).toMatchObject({ artistId: X, complete: true })
    // One list, so ListenBrainz's order: S1 (10) before S2 (5).
    expect(got.albums.map((a) => a.id)).toEqual([G(S1, 1), G(S2, 1), G(S1, 2), G(S2, 2)])
    expect(got.albums[1]!.mark).not.toBe('none')
    expect(got.albums[0]!.mark).toBe('none')
    const partials = kit.events.flatMap((e) => (e.event === 'music.albumsLikeProgress' ? [e.payload] : []))
    expect(partials).toHaveLength(2)
    expect(partials.every((p) => p.artistId === X && !p.complete)).toBe(true)
  })
})
