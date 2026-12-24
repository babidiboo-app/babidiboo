// Interactive lists live in memory for 30 minutes so grab.pick can find the row the user clicked.
import { targetKey } from '@shared/downloadTargets'
import type { GrabTarget, ListWants, ReleaseList } from '@shared/types'
import type { EnqueueRequest } from '../downloads/types'

export const LIST_TTL_MS = 30 * 60 * 1000
const MAX_ENTRIES = 100

export interface ListContent {
  list: ReleaseList
  /** What to enqueue for each row id. */
  requests: ReadonlyMap<string, EnqueueRequest>
}

export interface CachedList extends ListContent {
  /** Searches the named site again and returns the list with its copies merged in. */
  rejoin(site: string): Promise<ListContent>
  /** Ranks the copies already found for the Interactive filters' wants (no new search); later rejoins keep them. */
  rerank(wants: ListWants): Promise<ListContent>
}

interface Entry extends CachedList {
  storedAt: number
}

export interface ListCache {
  put(target: GrabTarget, value: CachedList): void
  /** The cached list for that target, or null when none or older than 30 minutes. */
  get(target: GrabTarget): CachedList | null
}

export function createListCache(now: () => number): ListCache {
  const entries = new Map<string, Entry>()
  const fresh = (e: Entry): boolean => now() - e.storedAt <= LIST_TTL_MS

  return {
    put(target, value) {
      for (const [key, e] of entries) if (!fresh(e)) entries.delete(key)
      const key = targetKey(target)
      entries.delete(key) // re-insert last: Map order = age order
      entries.set(key, { ...value, storedAt: now() })
      while (entries.size > MAX_ENTRIES) entries.delete(entries.keys().next().value as string)
    },
    get(target) {
      const key = targetKey(target)
      const e = entries.get(key)
      if (!e) return null
      if (!fresh(e)) {
        entries.delete(key)
        return null
      }
      return e
    }
  }
}
