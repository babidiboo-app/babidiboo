// Migration runner. Files live in src/main/db/migrations/<NNNN>_<name>.ts and default-export a
// Migration. They are collected by import.meta.glob, so adding one never edits a shared list.
//
// Rules (see build plan, "Migrations"):
// - Each slice owns a version range (slice Snn → nn00..nn99); the skeleton owns 0001..0099.
// - Every unapplied migration runs, in ascending version order, even if a higher one already
//   ran: branches merge in any order.
// - An applied migration is frozen. Its SQL checksum is stored; editing it later fails startup.
import { createHash } from 'node:crypto'
import { transaction, type Db } from './database'

export interface Migration {
  version: number
  name: string
  /** One or more SQL statements. */
  up: string
}

export interface MigrateResult {
  applied: number[]
}

/** Loads and validates migration modules keyed by file path. */
export function collectMigrations(modules: Record<string, Migration>): Migration[] {
  const seen = new Map<number, string>()
  const list = Object.entries(modules).map(([path, m]) => {
    const file = /([^/]+)\.ts$/.exec(path)?.[1] ?? path
    const match = /^(\d{4})_([a-z0-9_]+)$/.exec(file)
    if (!match) throw new Error(`Migration file name must be NNNN_snake_name.ts: ${path}`)
    if (Number(match[1]) !== m.version || match[2] !== m.name)
      throw new Error(`Migration ${path} declares version ${m.version} name "${m.name}", which does not match its file name`)
    if (!Number.isInteger(m.version) || m.version < 1) throw new Error(`Migration ${path} has an invalid version`)
    if (!m.up.trim()) throw new Error(`Migration ${path} has no SQL`)
    const other = seen.get(m.version)
    if (other) throw new Error(`Migrations ${other} and ${path} share version ${m.version}`)
    seen.set(m.version, path)
    return m
  })
  return list.sort((a, b) => a.version - b.version)
}

export function loadMigrations(): Migration[] {
  return collectMigrations(import.meta.glob<Migration>('./migrations/*.ts', { eager: true, import: 'default' }))
}

export function migrate(db: Db, migrations: Migration[] = loadMigrations()): MigrateResult {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    checksum TEXT NOT NULL,
    applied_at TEXT NOT NULL
  )`)
  const done = new Map(
    (db.prepare('SELECT version, name, checksum FROM schema_migrations').all() as { version: number; name: string; checksum: string }[]).map(
      (r) => [r.version, r]
    )
  )
  const applied: number[] = []
  for (const m of migrations) {
    const sum = createHash('sha256').update(m.up).digest('hex')
    const prior = done.get(m.version)
    if (prior) {
      if (prior.checksum !== sum)
        throw new Error(`Migration ${m.version}_${m.name} was edited after it ran. Add a new migration instead.`)
      continue
    }
    transaction(db, () => {
      db.exec(m.up)
      db.prepare('INSERT INTO schema_migrations (version, name, checksum, applied_at) VALUES (?, ?, ?, ?)').run(
        m.version,
        m.name,
        sum,
        new Date().toISOString()
      )
    })
    applied.push(m.version)
  }
  return { applied }
}
