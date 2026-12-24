// SQLite through node:sqlite (built into Electron 45's Node 24.22; no native rebuild).
// One connection, opened by main at startup and handed to services through ServiceDeps.
import { DatabaseSync } from 'node:sqlite'

export type Db = DatabaseSync

/** Opens (creating if needed) the app database. Pass ':memory:' in tests. */
export function openDatabase(file: string): Db {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA foreign_keys = ON')
  db.exec('PRAGMA busy_timeout = 5000')
  if (file !== ':memory:') db.exec('PRAGMA journal_mode = WAL')
  return db
}

/**
 * Runs fn inside BEGIN IMMEDIATE … COMMIT, rolling back on throw. Not re-entrant: nesting throws
 * (SQLite has no nested BEGIN), which keeps transaction boundaries visible in the caller.
 */
export function transaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const result = fn()
    db.exec('COMMIT')
    return result
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}
