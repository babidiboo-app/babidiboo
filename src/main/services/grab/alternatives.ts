// "Albums with these songs I can download": when Auto finds no whole copy of an album, the artist's other albums
// that hold most of its songs (a compilation, a reissue, a live set) and that Auto can get. A song counts as the
// same when its title passes the YouTube Music matcher's spelling rules.
import { typoGap } from '@shared/fuzzy'
import type { AlbumAlternative, AlbumView } from '@shared/types'
import type { ReleaseTracklist } from '../music-catalog'
import { coreTitle } from '../music-fetch/matching'

/** At least this share of the album's songs, and at least MIN_SHARED of them. */
export const MIN_SHARE = 0.5
export const MIN_SHARED = 2
/** The walk stops once this many albums are confirmed, or this many were looked at. */
export const ALTERNATIVES_SHOWN = 3
export const ALTERNATIVES_CHECKED = 6

/** One of the artist's other albums, through its release holding the most of the wanted songs. */
export interface AlternativeCandidate {
  albumId: string
  releaseId: string
  title: string
  year: string
  /** The wanted album's titles of the songs it holds, in the wanted album's order. */
  shared: string[]
  wantedCount: number
  extraCount: number
}

const sameSong = (a: string, b: string): boolean => typoGap(a, b) !== null

/** The album's distinct songs: its titles (first spelling kept) with their core form. */
function songsOf(album: AlbumView): { title: string; core: string }[] {
  const out: { title: string; core: string }[] = []
  for (const t of album.tracks) {
    const core = coreTitle(t.title, album.artist)
    if (core === '' || out.some((s) => sameSong(s.core, core))) continue
    out.push({ title: t.title, core })
  }
  return out
}

const laterWhenEmpty = (a: string, b: string): number => (a === b ? 0 : a === '' ? 1 : b === '' ? -1 : a < b ? -1 : 1)

/**
 * The artist's other albums holding at least half the wanted album's songs (and two of them), best first: the
 * largest share, then the fewest other tracks, then the earliest. One per album, through its best release.
 */
export function scoreAlternatives(wanted: AlbumView, releases: readonly ReleaseTracklist[]): AlternativeCandidate[] {
  const songs = songsOf(wanted)
  if (songs.length === 0) return []
  const best = new Map<string, AlternativeCandidate & { date: string }>()
  for (const release of releases) {
    if (release.albumId === wanted.id) continue
    const cores = release.tracks.map((t) => coreTitle(t, wanted.artist)).filter((c) => c !== '')
    const shared = songs.filter((s) => cores.some((c) => sameSong(c, s.core)))
    if (shared.length < MIN_SHARED || shared.length / songs.length < MIN_SHARE) continue
    const candidate = {
      albumId: release.albumId,
      releaseId: release.releaseId,
      title: release.albumTitle,
      year: release.year,
      date: release.date,
      shared: shared.map((s) => s.title),
      wantedCount: songs.length,
      extraCount: cores.filter((c) => !songs.some((s) => sameSong(c, s.core))).length
    }
    const held = best.get(release.albumId)
    if (
      !held ||
      candidate.shared.length > held.shared.length ||
      (candidate.shared.length === held.shared.length &&
        (candidate.extraCount < held.extraCount || (candidate.extraCount === held.extraCount && laterWhenEmpty(candidate.date, held.date) < 0)))
    ) {
      best.set(release.albumId, candidate)
    }
  }
  return [...best.values()]
    .sort((a, b) => b.shared.length - a.shared.length || a.extraCount - b.extraCount || laterWhenEmpty(a.year, b.year) || a.title.localeCompare(b.title))
    .map(({ date: _date, ...candidate }) => candidate)
}

/** How one candidate is looked at: `open` loads it once, then its torrent copy, then (only without one) YouTube Music. */
export interface AvailabilityChecks<T> {
  open(candidate: AlternativeCandidate): Promise<T>
  torrent(opened: T): Promise<boolean>
  youtube(opened: T): Promise<boolean>
  /** What the list shows for it. */
  show(candidate: AlternativeCandidate, opened: T, source: AlbumAlternative['source']): AlbumAlternative
}

/**
 * Walks the candidates in order and keeps those Auto can get, torrent first, until ALTERNATIVES_SHOWN are found or
 * ALTERNATIVES_CHECKED were looked at. A candidate that fails to load or to be asked about is left out.
 * `failed`: every candidate looked at failed that way, so "none" may only mean "could not ask".
 */
export async function findAvailable<T>(
  candidates: readonly AlternativeCandidate[],
  checks: AvailabilityChecks<T>,
  found: (albums: AlbumAlternative[]) => void = () => {}
): Promise<{ albums: AlbumAlternative[]; failed: boolean }> {
  const albums: AlbumAlternative[] = []
  let checked = 0
  let errors = 0
  for (const candidate of candidates) {
    if (albums.length >= ALTERNATIVES_SHOWN || checked >= ALTERNATIVES_CHECKED) break
    checked++
    try {
      const opened = await checks.open(candidate)
      const source = (await checks.torrent(opened)) ? 'torrent' : (await checks.youtube(opened)) ? 'youtubeMusic' : null
      console.info(`[grab] album alternatives: "${candidate.title}" (${candidate.shared.length} of ${candidate.wantedCount} songs): ${source ?? 'no whole copy'}`)
      if (!source) continue
      albums.push(checks.show(candidate, opened, source))
      found([...albums])
    } catch (error) {
      errors++
      console.info(`[grab] album alternatives: "${candidate.title}" could not be checked (${String(error)})`)
    }
  }
  return { albums, failed: checked > 0 && errors === checked }
}
