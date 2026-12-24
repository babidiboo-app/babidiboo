// Past searches per tab (Movies, TV Shows, Music), for the search box's suggestions. Kept in the
// app database only; never sent anywhere. Newest first, one entry per search whatever its capitals,
// at most SEARCH_HISTORY_CAP per tab.
import { SEARCH_HISTORY_CAP, type SearchKind } from '@shared/types'
import { transaction, type Db } from '../../db/database'

export interface SearchHistory {
  /** The tab's past searches, newest first. */
  list(kind: SearchKind): string[]
  /** Puts a search at the top (moving it there when it was already in), drops the oldest past the cap. Returns the new list. */
  add(kind: SearchKind, query: string): string[]
  /** Forgets one search (any capitals). Returns the new list. */
  remove(kind: SearchKind, query: string): string[]
  /** Forgets every search on every tab. */
  clear(): void
}

/** Trimmed, inner spaces collapsed: what is shown and stored. */
export function tidy(query: string): string {
  return query.trim().replace(/\s+/g, ' ')
}

/** The key that makes "Dune" and "dune " the same search. */
export function fold(query: string): string {
  return tidy(query).toLowerCase()
}

export function createSearchHistory(db: Db, cap = SEARCH_HISTORY_CAP): SearchHistory {
  const select = db.prepare('SELECT query FROM search_history WHERE kind = ? ORDER BY used DESC')
  const upsert = db.prepare(
    `INSERT INTO search_history (kind, query, folded, used)
     VALUES (?, ?, ?, (SELECT COALESCE(MAX(used), 0) + 1 FROM search_history))
     ON CONFLICT (kind, folded) DO UPDATE SET query = excluded.query, used = excluded.used`
  )
  const trim = db.prepare(
    `DELETE FROM search_history WHERE kind = ? AND folded NOT IN
       (SELECT folded FROM search_history WHERE kind = ? ORDER BY used DESC LIMIT ?)`
  )
  const forget = db.prepare('DELETE FROM search_history WHERE kind = ? AND folded = ?')
  const forgetAll = db.prepare('DELETE FROM search_history')

  const list = (kind: SearchKind) => (select.all(kind) as { query: string }[]).map((r) => r.query)

  return {
    list,
    add(kind, query) {
      const shown = tidy(query)
      if (!shown) return list(kind)
      transaction(db, () => {
        upsert.run(kind, shown, fold(shown))
        trim.run(kind, kind, cap)
      })
      return list(kind)
    },
    remove(kind, query) {
      forget.run(kind, fold(query))
      return list(kind)
    },
    clear() {
      forgetAll.run()
    }
  }
}
