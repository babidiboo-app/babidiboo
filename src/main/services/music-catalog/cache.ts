// One-day disk cache of everything fetched while browsing: search answers, album and artist pages,
// small pictures. Full-size cover art never goes through here. The cache is its own disposable
// SQLite file (the rest of the app tells us where); losing it costs only some waiting.
import type { Db } from '../../db/database'

export const CACHE_TTL_MS = 24 * 3600 * 1000
const PURGE_EVERY_MS = 3600 * 1000

export interface CachedAnswer {
  status: number
  type: string
  body: Uint8Array
}

export interface HttpCache {
  get(key: string): CachedAnswer | null
  put(key: string, answer: CachedAnswer): void
  /** Removes answers older than a day; returns how many. */
  purge(): number
}

/** `openDb` runs on first use, so an unused catalog never creates the file. */
export function createHttpCache(openDb: () => Db, now: () => number): HttpCache {
  let db: Db | null = null
  let lastPurge = now()
  const handle = (): Db => {
    if (!db) {
      db = openDb()
      db.exec('CREATE TABLE IF NOT EXISTS http_cache (key TEXT PRIMARY KEY, status INTEGER NOT NULL, type TEXT NOT NULL, body BLOB, fetched_at INTEGER NOT NULL)')
      purge()
    }
    return db
  }
  const purge = (): number => {
    lastPurge = now()
    return Number(handle().prepare('DELETE FROM http_cache WHERE fetched_at <= ?').run(now() - CACHE_TTL_MS).changes)
  }
  return {
    get(key) {
      const row = handle().prepare('SELECT status, type, body, fetched_at FROM http_cache WHERE key = ?').get(key) as
        | { status: number; type: string; body: Uint8Array | null; fetched_at: number }
        | undefined
      if (!row || now() - row.fetched_at >= CACHE_TTL_MS) return null
      // SQLite stores an empty body as NULL.
      return { status: row.status, type: row.type, body: row.body ?? new Uint8Array() }
    },
    put(key, answer) {
      handle().prepare('INSERT OR REPLACE INTO http_cache (key, status, type, body, fetched_at) VALUES (?, ?, ?, ?, ?)').run(key, answer.status, answer.type, answer.body, now())
      // Keep the file at about a day of browsing.
      if (now() - lastPurge >= PURGE_EVERY_MS) purge()
    },
    purge
  }
}
