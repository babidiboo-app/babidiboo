// Play counts from ListenBrainz (MusicBrainz's sister project). Plays only rank and label what
// MusicBrainz found, so a ListenBrainz refusal never fails a page: the page shows without them.
// ListenBrainz answers 401 ("you need to provide an Auth token for this endpoint") to anonymous
// calls it has no cached answer for, top-recordings-for-artist among them (seen 2026-10-26).
import { isAppError } from '@shared/errors'
import type { MusicHttp } from './client'
import { LB, type LbCount, type LbTop, type Release } from './musicbrainz'

/** ListenBrainz's MAX_ITEMS_PER_GET: ids per popularity call. */
export const POPULARITY_BATCH = 1000

const without = (what: string, error: unknown): void => {
  // A bug is not a refusal: only the outside service's answers are forgiven.
  if (!isAppError(error)) throw error
  console.warn(`[music] ListenBrainz ${what} unavailable, showing without plays: ${error.message}`)
}

/** Total listens per MusicBrainz id, 0 for ids it does not know or when ListenBrainz refuses. */
export async function popularity(http: MusicHttp, kind: 'recording' | 'release-group' | 'artist', ids: string[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = {}
  for (let at = 0; at < ids.length; at += POPULARITY_BATCH) {
    const body = JSON.stringify({ [`${kind.replace('-', '_')}_mbids`]: ids.slice(at, at + POPULARITY_BATCH) })
    try {
      const rows = await http.json<LbCount[]>(`${LB}/popularity/${kind}`, { method: 'POST', body })
      for (const row of rows ?? []) {
        const id = row.recording_mbid ?? row.release_group_mbid ?? row.artist_mbid
        if (id) counts[id] = row.total_listen_count ?? 0
      }
    } catch (error) {
      without(`${kind} plays`, error)
      return counts
    }
  }
  return counts
}

/** The artist's most played recordings, or null when ListenBrainz will not say (callers rank another way). */
export async function topRecordings(http: MusicHttp, artistId: string): Promise<LbTop[] | null> {
  try {
    return (await http.json<LbTop[]>(`${LB}/popularity/top-recordings-for-artist/${artistId}`)) ?? []
  } catch (error) {
    without('top recordings', error)
    return null
  }
}

/** Plays of every recording on these releases, in the shape of top recordings (unplayed ones left out). */
export async function recordingPlays(http: MusicHttp, releases: Release[]): Promise<LbTop[]> {
  const names = new Map<string, string>()
  for (const track of releases.flatMap((r) => (r.media ?? []).flatMap((m) => m.tracks ?? []))) {
    if (track.recording && !track.recording.video) names.set(track.recording.id, track.recording.title)
  }
  const counts = await popularity(http, 'recording', [...names.keys()])
  return [...names].flatMap(([id, name]) => (counts[id] ? [{ recording_mbid: id, recording_name: name, total_listen_count: counts[id] }] : []))
}
