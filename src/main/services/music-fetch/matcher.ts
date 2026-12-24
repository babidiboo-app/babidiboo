// Finds the YouTube Music video for a wanted track. A track that names its album is looked for on
// that album's page first, so a whole album costs one album lookup (SPEC: one lookup per album);
// anything not found there falls back to a song search.
import { typoGap } from '@shared/fuzzy'
import { artistsAgree, coreTitle, pickByName, pickCandidate, type Candidate, type WantedTrack } from './matching'
import type { YtMusicApi } from './ytmusic'

export interface YtMatch {
  videoId: string
  title: string
  durationSeconds: number
}

const ALBUM_MEMORY_MS = 30 * 60_000

export interface Matcher {
  match(wanted: WantedTrack): Promise<YtMatch | null>
  /** A song the music catalog does not list, by its names alone (matching.ts pickByName); `album` '' when unknown. */
  byName(wanted: WantedTrack): Promise<Candidate | null>
}

export function createMatcher(api: YtMusicApi, now: () => number): Matcher {
  // artist|album → the album page's tracks (null: not on YouTube Music). Remembered, misses too,
  // so a 12-track album that is not there does not search 12 times.
  const albums = new Map<string, { at: number; tracks: Promise<Candidate[] | null> }>()

  function albumTracks(artist: string, album: string): Promise<Candidate[] | null> {
    const key = `${artist}|${album}`.toLowerCase()
    const known = albums.get(key)
    if (known && now() - known.at < ALBUM_MEMORY_MS) return known.tracks
    const tracks = (async () => {
      // Same artist, same title (the exact spelling first, then the closest), in search order.
      const [hit] = (await api.searchAlbums(`${artist} ${album}`))
        .map((candidate, order) => ({ candidate, order, gap: artistsAgree(artist, candidate.artist) ? typoGap(coreTitle(candidate.title, artist), coreTitle(album, artist)) : null }))
        .filter((c): c is typeof c & { gap: number } => c.gap !== null)
        .sort((a, b) => a.gap - b.gap || a.order - b.order)
        .map((c) => c.candidate)
      return hit ? api.albumTracks(hit.browseId) : null
    })()
    albums.set(key, { at: now(), tracks })
    // A failed lookup (network, busy) must not be remembered as "not there".
    tracks.catch(() => albums.delete(key))
    return tracks
  }

  const toMatch = (found: Candidate, wanted: WantedTrack): YtMatch => ({
    videoId: found.videoId,
    title: found.title,
    durationSeconds: found.durationSeconds ?? wanted.durationSeconds ?? 0
  })

  return {
    async match(wanted) {
      if (wanted.album) {
        const tracks = await albumTracks(wanted.artist, wanted.album)
        const found = tracks ? pickCandidate(wanted, tracks, true) : null
        if (found) return toMatch(found, wanted)
      }
      const found = pickCandidate(wanted, await api.searchSongs(`${wanted.artist} ${wanted.title}`))
      return found ? toMatch(found, wanted) : null
    },
    async byName(wanted) {
      return pickByName(wanted, await api.searchSongs(`${wanted.artist} ${wanted.title}`))
    }
  }
}
