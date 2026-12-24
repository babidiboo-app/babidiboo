// "Downloaded" marks, from the download history only.
import type { Mark } from '@shared/types'
import type { Db } from '../../db/database'

/** Volumes downloaded of each book id; null for a book downloaded without a volume number. */
export type BookHistory = Map<string, Set<number | null>>

export function loadHistory(db: Db): BookHistory {
  const rows = db.prepare("SELECT DISTINCT book_id, volume FROM history WHERE item_kind = 'book'").all() as { book_id: string; volume: number | null }[]
  const history: BookHistory = new Map()
  for (const { book_id, volume } of rows) {
    const volumes = history.get(book_id)
    if (volumes) volumes.add(volume)
    else history.set(book_id, new Set([volume]))
  }
  return history
}

/**
 * Volumes downloaded under any id the series goes by: which entry stands for a series can change from one
 * search to the next. `members` gives the number of an entry that was itself one volume.
 */
export function downloadedVolumes(history: BookHistory, members: ReadonlyMap<string, number | null>): Set<number | null> {
  const got = new Set<number | null>()
  if (history.size === 0) return got
  for (const [id, number] of members) for (const volume of history.get(id) ?? []) got.add(volume ?? number)
  return got
}

/** `volumes` is null for a book on its own, empty for a series whose volumes are not known. */
export function bookMark(got: ReadonlySet<number | null>, volumes: readonly number[] | null): Mark {
  if (got.size === 0) return 'none'
  return volumes === null || (volumes.length > 0 && volumes.every((n) => got.has(n))) ? 'downloaded' : 'partly'
}
