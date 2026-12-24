// "Recommended for you" on the Music tab (SPEC "Before any search"). From the download history: the
// artists of the albums downloaded from last, their similar artists on ListenBrainz, and those artists'
// most played albums not downloaded yet. With nothing downloaded: this week's most played albums and
// artists on ListenBrainz. At most 25 requests on a first visit; every answer stays on disk a day.
// ListenBrainz's similar recordings (a "Songs like yours" row) are left out: they answered nothing for
// any song tried in October 2026, the ListenBrainz website's own track pages included.
import { isAppError } from '@shared/errors'
import type { AlbumRow, AlbumsLike, ArtistRow, MusicRecommended } from '@shared/types'
import type { Db } from '../../db/database'
import type { MusicHttp } from './client'
import { albumMark, type HistoryIndex } from './marks'
import { LB, MB, type RG } from './musicbrainz'
import { artistPictureUrl, coverUrl } from './pictures'
import { artistAlbums } from './search'

export const LABS = 'https://labs.api.listenbrainz.org'
/** The one the ListenBrainz website's own "similar artists" uses (explore page). */
export const SIMILAR_ARTISTS_ALGORITHM = 'session_based_days_7500_session_300_contribution_5_threshold_10_limit_100_filter_True_skip_30'
/** Latest distinct albums downloaded from, looked up for their artist (one MusicBrainz request each). */
export const SEED_ALBUMS = 8
/** Artists whose similar artists are asked for (one ListenBrainz request each). */
export const SEED_ARTISTS = 5
/** Similar artists shown, whose albums are asked for (one MusicBrainz and one ListenBrainz request each). */
export const SIMILAR_ARTISTS = 6
export const ALBUMS_PER_ARTIST = 2
/** "Similar artists" on an artist page (one ListenBrainz request, the one the Music tab makes for it). */
export const SIMILAR_ON_PAGE = 10
/** Rows of each list when nothing was downloaded yet. */
export const POPULAR_LIMIT = 20
/** MusicBrainz's "Various Artists": compilations say nothing about taste. */
const VARIOUS_ARTISTS = '89ad4ac3-39f7-470e-963a-56509c546377'
/** One address per artist, whichever page asks, so the answer is cached once. */
const similarArtistsUrl = (artistId: string): string => `${LABS}/similar-artists/json?artist_mbids=${artistId}&algorithm=${SIMILAR_ARTISTS_ALGORITHM}`

export interface AlbumSeed {
  albumId: string
  songs: number
  /** History row id of the newest download from it: larger is newer. */
  last: number
}

/** Line of ListenBrainz's similar-artists answer. */
export interface SimilarArtist {
  artist_mbid?: string | null
  name?: string | null
  comment?: string | null
  type?: string | null
  score?: number | null
}

interface SitewideGroup {
  release_group_mbid?: string | null
  release_group_name?: string | null
  artist_name?: string | null
  artist_mbids?: string[] | null
  listen_count?: number | null
}

interface SitewideArtist {
  artist_mbid?: string | null
  artist_name?: string | null
  listen_count?: number | null
}

/** The albums downloaded from last, newest first, with how many songs came from each. */
export function latestAlbums(db: Db): AlbumSeed[] {
  return db
    // Songs found on YouTube Music by their names are filed under no catalog album (ytmAlbumId).
    .prepare("SELECT album_id AS albumId, COUNT(*) AS songs, MAX(id) AS last FROM history WHERE item_kind = 'song' AND album_id NOT LIKE 'ytm:%' GROUP BY album_id ORDER BY last DESC LIMIT ?")
    .all(SEED_ALBUMS) as unknown as AlbumSeed[]
}

/** The artists downloaded most (songs summed over their albums), then the one downloaded from last. */
export function seedArtists(albums: readonly AlbumSeed[], artistOf: ReadonlyMap<string, string>, limit = SEED_ARTISTS): string[] {
  const tally = new Map<string, { songs: number; last: number }>()
  for (const album of albums) {
    const artist = artistOf.get(album.albumId)
    if (!artist || artist === VARIOUS_ARTISTS) continue
    const t = tally.get(artist) ?? { songs: 0, last: 0 }
    t.songs += album.songs
    t.last = Math.max(t.last, album.last)
    tally.set(artist, t)
  }
  return [...tally]
    .sort(([, a], [, b]) => b.songs - a.songs || b.last - a.last)
    .slice(0, limit)
    .map(([id]) => id)
}

/**
 * One list per seed, the seed downloaded most first. An artist several seeds share comes first; then the
 * one ranked higher in its seed's list (highest score first), so every seed gets a turn; then the seed
 * downloaded more. The seeds themselves are left out.
 */
export function mergeSimilar(lists: readonly (readonly SimilarArtist[])[], seeds: ReadonlySet<string>, limit = SIMILAR_ARTISTS): SimilarArtist[] {
  const tally = new Map<string, { artist: SimilarArtist; seeds: number; rank: number; seed: number }>()
  lists.forEach((list, seed) => {
    const ranked = [...list].sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
    const counted = new Set<string>()
    ranked.forEach((artist, rank) => {
      const id = artist.artist_mbid
      if (!id || !artist.name || seeds.has(id) || id === VARIOUS_ARTISTS || counted.has(id)) return
      counted.add(id)
      const known = tally.get(id)
      if (known) known.seeds++
      else tally.set(id, { artist, seeds: 1, rank, seed })
    })
  })
  return [...tally.values()]
    .sort((a, b) => b.seeds - a.seeds || a.rank - b.rank || a.seed - b.seed)
    .slice(0, limit)
    .map((t) => t.artist)
}

/** Each artist's most played albums not in `skip`, taken in turns: every artist's first, then every second. */
export function pickAlbums(perArtist: readonly (readonly AlbumRow[] | undefined)[], skip: ReadonlySet<string>, each = ALBUMS_PER_ARTIST): AlbumRow[] {
  const fresh = perArtist.map((rows) => (rows ?? []).filter((r) => !skip.has(r.id)).slice(0, each))
  const picked: AlbumRow[] = []
  const seen = new Set<string>()
  for (let round = 0; round < each; round++) {
    for (const rows of fresh) {
      const row = rows[round]
      if (row && !seen.has(row.id)) {
        seen.add(row.id)
        picked.push(row)
      }
    }
  }
  return picked
}

/** ListenBrainz's weekly charts as rows: each album once (its releases are counted apart), downloaded ones marked. */
export function popularRows(groups: readonly SitewideGroup[], artists: readonly SitewideArtist[], history: HistoryIndex): Pick<MusicRecommended, 'albums' | 'artists'> {
  const albums: AlbumRow[] = []
  const seen = new Set<string>()
  for (const g of groups) {
    const id = g.release_group_mbid
    if (!id || !g.release_group_name || seen.has(id)) continue
    seen.add(id)
    albums.push({
      id,
      title: g.release_group_name,
      artist: g.artist_name ?? '',
      artistId: g.artist_mbids?.[0] ?? '',
      type: '',
      kind: 'Studio',
      year: '',
      listens: g.listen_count ?? 0,
      coverUrl: coverUrl(id),
      mark: albumMark(history, id, [])
    })
  }
  const rows: ArtistRow[] = artists.flatMap((a) =>
    a.artist_mbid && a.artist_name
      ? [{ id: a.artist_mbid, name: a.artist_name, about: '', listens: a.listen_count ?? 0, pictureUrl: artistPictureUrl(a.artist_mbid), mark: 'none' as const }]
      : []
  )
  return { albums: albums.slice(0, POPULAR_LIMIT), artists: rows.slice(0, POPULAR_LIMIT) }
}

const artistRow = (a: SimilarArtist): ArtistRow => ({
  id: a.artist_mbid!,
  name: a.name!,
  about: [a.type, a.comment].filter(Boolean).join(' · '),
  listens: 0,
  pictureUrl: artistPictureUrl(a.artist_mbid!),
  mark: 'none'
})

/** An outside service that cannot answer one part costs that part only; leaving the page, or a bug, stops everything. */
function skipped(what: string, error: unknown): null {
  if (!isAppError(error) || error.code === 'CANCELLED') throw error
  console.warn(`[music] recommended: ${what} unavailable: ${error.message}`)
  return null
}

async function popularNow(http: MusicHttp, history: HistoryIndex): Promise<MusicRecommended> {
  // The same album comes several times (one line per release), hence more lines than shown.
  const groups = await http.json<{ payload?: { release_groups?: SitewideGroup[] } }>(`${LB}/stats/sitewide/release-groups?range=week&count=60`)
  const artists = await http.json<{ payload?: { artists?: SitewideArtist[] } }>(`${LB}/stats/sitewide/artists?range=week&count=${POPULAR_LIMIT}`)
  return { basis: 'popular', ...popularRows(groups?.payload?.release_groups ?? [], artists?.payload?.artists ?? [], history), complete: true }
}

/** ListenBrainz's similar artists of one artist, best first, without it. */
export async function similarArtists(http: MusicHttp, artistId: string, limit = SIMILAR_ON_PAGE): Promise<ArtistRow[]> {
  const list = await http.json<SimilarArtist[]>(similarArtistsUrl(artistId))
  return mergeSimilar([list ?? []], new Set([artistId]), limit).map(artistRow)
}

/**
 * The artists' most played albums not in `skip`, asked for all at once; `onPartial` gets the albums so far
 * each time one artist's answer comes. An artist whose albums cannot be fetched is left out.
 */
async function albumsOf(http: MusicHttp, history: HistoryIndex, artists: readonly ArtistRow[], skip: ReadonlySet<string>, onPartial?: (albums: AlbumRow[]) => void): Promise<AlbumRow[]> {
  const perArtist: (AlbumRow[] | undefined)[] = artists.map(() => undefined)
  await Promise.all(
    artists.map(async (artist, i) => {
      perArtist[i] = (await artistAlbums(http, history, artist).catch((e: unknown) => skipped(`albums of ${artist.name}`, e))) ?? []
      onPartial?.(pickAlbums(perArtist, skip))
    })
  )
  return pickAlbums(perArtist, skip)
}

/** The whole view; `onPartial` gets each snapshot before it (the similar artists first, then albums as they come). */
export async function recommend(http: MusicHttp, db: Db, history: HistoryIndex, onPartial?: (partial: MusicRecommended) => void): Promise<MusicRecommended> {
  const albums = latestAlbums(db)
  if (albums.length === 0) return popularNow(http, history)

  // The same address the album page asks, so a visited album costs nothing.
  const artistOf = new Map<string, string>()
  await Promise.all(
    albums.map(async ({ albumId }) => {
      const rg = await http.json<RG>(`${MB}/release-group/${albumId}?fmt=json&inc=artist-credits+releases`).catch((e: unknown) => skipped(`album ${albumId}`, e))
      const artist = rg?.['artist-credit']?.[0]?.artist.id
      if (artist) artistOf.set(albumId, artist)
    })
  )
  const seeds = seedArtists(albums, artistOf)
  const lists = await Promise.all(
    seeds.map(
      async (seed) =>
        (await http
          .json<SimilarArtist[]>(similarArtistsUrl(seed))
          .catch((e: unknown) => skipped(`artists like ${seed}`, e))) ?? []
    )
  )
  const artists = mergeSimilar(lists, new Set(seeds)).map(artistRow)
  if (artists.length === 0) return popularNow(http, history)

  onPartial?.({ basis: 'history', albums: [], artists, complete: false })
  const picked = await albumsOf(http, history, artists, new Set(history.byAlbum.keys()), (sofar) => onPartial?.({ basis: 'history', albums: sofar, artists, complete: false }))
  return { basis: 'history', albums: picked, artists, complete: true }
}

/**
 * Album page "Albums from artists like this one": the most played albums of the album artist's similar
 * artists, downloaded ones marked rather than left out. `onPartial` gets the albums so far as they come.
 */
export async function albumsLike(http: MusicHttp, history: HistoryIndex, artistId: string, onPartial?: (partial: AlbumsLike) => void): Promise<AlbumsLike> {
  const artists = await similarArtists(http, artistId, SIMILAR_ARTISTS)
  const albums = await albumsOf(http, history, artists, new Set(), (sofar) => onPartial?.({ artistId, albums: sofar, complete: false }))
  return { artistId, albums, complete: true }
}
