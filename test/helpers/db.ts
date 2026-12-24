// A real in-memory SQLite database with every migration applied. Use this instead of mocking
// the database: it is fast, isolated per test, and catches SQL mistakes.
import { openDatabase, type Db } from '../../src/main/db/database'
import { migrate } from '../../src/main/db/migrate'

export function createTestDb(): Db {
  const db = openDatabase(':memory:')
  migrate(db)
  return db
}
