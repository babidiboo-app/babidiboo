// "Downloaded" marks, from the download history only (SPEC: Library model). The app never looks at
// the user's folders; a song is marked once babidiboo finished downloading it.
import type { Mark } from '@shared/types'
import type { Db } from '../../db/database'

export interface HistoryIndex {
  /** Every recording downloaded, from whichever album. */
  recordings: Set<string>
  /** Recordings downloaded from each album (release group). */
  byAlbum: Map<string, Set<string>>
}

export function loadHistory(db: Db): HistoryIndex {
  const rows = db.prepare("SELECT recording_id, album_id FROM history WHERE item_kind = 'song'").all() as { recording_id: string; album_id: string }[]
  const recordings = new Set<string>()
  const byAlbum = new Map<string, Set<string>>()
  for (const { recording_id, album_id } of rows) {
    recordings.add(recording_id)
    const set = byAlbum.get(album_id) ?? new Set<string>()
    set.add(recording_id)
    byAlbum.set(album_id, set)
  }
  return { recordings, byAlbum }
}

/** A song is downloaded when any of the recordings that make up the song is. */
export const songMark = (h: HistoryIndex, recordingIds: Iterable<string>): Mark => {
  for (const id of recordingIds) if (h.recordings.has(id)) return 'downloaded'
  return 'none'
}

/** Every track downloaded → downloaded; some → partly. Without a track list, any download from the album → partly. */
export function albumMark(h: HistoryIndex, albumId: string, trackIds: readonly string[]): Mark {
  if (trackIds.length === 0) return h.byAlbum.has(albumId) ? 'partly' : 'none'
  const got = trackIds.filter((id) => h.recordings.has(id)).length
  return got === 0 ? 'none' : got === trackIds.length ? 'downloaded' : 'partly'
}

/** Marks of several parts (an artist's songs): all marked → downloaded, some → partly. */
export function rollUp(marks: readonly Mark[]): Mark {
  if (marks.every((m) => m === 'none')) return 'none'
  return marks.every((m) => m === 'downloaded') ? 'downloaded' : 'partly'
}
