import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openDatabase, transaction, type Db } from './database'
import { collectMigrations, loadMigrations, migrate, type Migration } from './migrate'

const EXPECTED_TABLES = [
  'debrid_torrents',
  'download_items',
  'downloads',
  'feeds',
  'history',
  'http_parts',
  'indexer_accounts',
  'indexer_health',
  'kv',
  'pending_moves',
  'schema_migrations',
  'secrets',
  'settings',
  'torrent_files',
  'torrents'
]

const schema = (db: Db) =>
  db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()
const tables = (db: Db) =>
  (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as {
    name: string
  }[]).map((r) => r.name)
const m = (version: number, name: string, up: string): Migration => ({ version, name, up })

let dir: string | null = null
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = null
})

describe('migrate on the real migrations', () => {
  it('builds the whole schema on a fresh database', () => {
    const db = openDatabase(':memory:')
    const result = migrate(db)
    expect(result.applied).toEqual(loadMigrations().map((x) => x.version))
    expect(result.applied[0]).toBe(1)
    expect(tables(db)).toEqual(expect.arrayContaining(EXPECTED_TABLES))
  })

  it('is a no-op the second time and leaves the schema byte-identical', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const before = schema(db)
    expect(migrate(db).applied).toEqual([])
    expect(schema(db)).toEqual(before)
  })

  it('stays applied across app restarts on a file database', () => {
    dir = mkdtempSync(join(tmpdir(), 'babi-db-'))
    const file = join(dir, 'babidiboo.sqlite')
    const first = openDatabase(file)
    expect(migrate(first).applied.length).toBeGreaterThan(0)
    first.close()
    const second = openDatabase(file)
    expect(migrate(second).applied).toEqual([])
    expect(second.prepare('PRAGMA journal_mode').get()).toEqual({ journal_mode: 'wal' })
    second.close()
  })

  it('enforces foreign keys: removing a download removes its items', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const now = new Date().toISOString()
    db.prepare(
      `INSERT INTO downloads (id, title, media, target, method, state, position, created_at, updated_at)
       VALUES (1, 'Dune: Part Two (2024)', 'movie', '{"kind":"movie","tmdbId":693134}', 'torrent', 'waiting', 1, ?, ?)`
    ).run(now, now)
    db.prepare(`INSERT INTO download_items (download_id, item_kind, tmdb_id, title, state) VALUES (1, 'movie', 693134, 'Dune', 'pending')`).run()
    db.prepare('DELETE FROM downloads WHERE id = 1').run()
    expect(db.prepare('SELECT COUNT(*) AS n FROM download_items').get()).toEqual({ n: 0 })
  })

  it('refuses a history row that cannot be matched back to its item', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const insert = db.prepare(
      `INSERT INTO history (item_kind, tmdb_id, season, episode, title, method, dest_path, downloaded_at)
       VALUES ('episode', 136315, ?, 3, 'The Bear S02E03', 'torrent', '/tv/x.mkv', '2026-10-20T00:00:00Z')`
    )
    expect(() => insert.run(null)).toThrow(/CHECK constraint/)
    expect(() => insert.run(2)).not.toThrow()
  })
})

describe('migrate rules', () => {
  it('applies a lower version that arrived after a higher one already ran (branches merge in any order)', () => {
    const db = openDatabase(':memory:')
    migrate(db, [m(1, 'a', 'CREATE TABLE a (x)'), m(300, 'c', 'CREATE TABLE c (x)')])
    const result = migrate(db, [m(1, 'a', 'CREATE TABLE a (x)'), m(200, 'b', 'CREATE TABLE b (x)'), m(300, 'c', 'CREATE TABLE c (x)')])
    expect(result.applied).toEqual([200])
    expect(tables(db)).toEqual(expect.arrayContaining(['a', 'b', 'c']))
  })

  it('refuses to start when an applied migration was edited', () => {
    const db = openDatabase(':memory:')
    migrate(db, [m(1, 'a', 'CREATE TABLE a (x)')])
    expect(() => migrate(db, [m(1, 'a', 'CREATE TABLE a (x, y)')])).toThrow(/edited after it ran/)
  })

  it('rolls back a failing migration completely and records nothing', () => {
    const db = openDatabase(':memory:')
    expect(() => migrate(db, [m(1, 'bad', 'CREATE TABLE half (x); THIS IS NOT SQL')])).toThrow()
    expect(tables(db)).not.toContain('half')
    expect(db.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get()).toEqual({ n: 0 })
    expect(migrate(db, [m(1, 'bad', 'CREATE TABLE half (x)')]).applied).toEqual([1])
  })
})

describe('0090 codec profile', () => {
  const before = loadMigrations().filter((x) => x.version !== 90)
  const stored = (db: Db) => {
    const row = db.prepare("SELECT value FROM settings WHERE key = 'quality'").get()
    return JSON.parse(String(row?.value))
  }
  const quality = (preferSmaller: boolean) => ({
    video: { mode: 'custom', preferSmaller, allowLossless: true, resolution: { movies: '720p', tv: '1080p' } },
    music: { mode: 'default', allowLossless: false, rank: ['youtubeMusic', 'mp3_320'] }
  })
  const upgrade = (old: unknown) => {
    const db = openDatabase(':memory:')
    migrate(db, before)
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality', ?)").run(JSON.stringify(old))
    expect(migrate(db).applied).toEqual([90])
    return stored(db)
  }

  it('turns the old "Save space" switch on into Prefer storage efficiency', () => {
    expect(upgrade(quality(true)).video).toEqual({ mode: 'custom', codecProfile: 'preferStorage', allowLossless: true, resolution: { movies: '720p', tv: '1080p' } })
  })

  it('turns it off into Default, and touches nothing else', () => {
    const next = upgrade(quality(false))
    expect(next.video).toEqual({ mode: 'custom', codecProfile: 'default', allowLossless: true, resolution: { movies: '720p', tv: '1080p' } })
    expect(next.music).toEqual(quality(false).music)
  })

  it('leaves a quality row that already has a profile, and other settings rows, alone', () => {
    const db = openDatabase(':memory:')
    migrate(db, before)
    const done = { video: { mode: 'custom', codecProfile: 'storage' }, music: {} }
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality', ?), ('seeding', '{\"preferSmaller\":true}')").run(JSON.stringify(done))
    migrate(db)
    expect(stored(db)).toEqual(done)
    expect(db.prepare("SELECT value FROM settings WHERE key = 'seeding'").get()).toEqual({ value: '{"preferSmaller":true}' })
  })

  it('is fine on a database with no saved quality at all', () => {
    const db = openDatabase(':memory:')
    migrate(db, before)
    expect(() => migrate(db)).not.toThrow()
  })
})

describe('0092 drop the torrent proxy', () => {
  const before = loadMigrations().filter((x) => x.version !== 92)
  const stored = (db: Db) => JSON.parse(String(db.prepare("SELECT value FROM settings WHERE key = 'torrent'").get()?.value))
  const upgrade = (old: unknown) => {
    const db = openDatabase(':memory:')
    migrate(db, before)
    db.prepare("INSERT INTO settings (key, value) VALUES ('torrent', ?)").run(JSON.stringify(old))
    expect(migrate(db).applied).toEqual([92])
    return stored(db)
  }

  it('drops a saved proxy address and keeps the VPN warning choice', () => {
    expect(upgrade({ vpnWarning: false, socksProxy: '10.64.0.1:1080' })).toEqual({ vpnWarning: false })
    expect(upgrade({ vpnWarning: true, socksProxy: '' })).toEqual({ vpnWarning: true })
  })

  it('leaves a torrent row without one alone', () => {
    expect(upgrade({ vpnWarning: false })).toEqual({ vpnWarning: false })
  })
})

describe('0093 languages', () => {
  // 1401 repairs what 0093 writes on SQLite 3.54+, so an upgrade from before 0093 runs both.
  const before = loadMigrations().filter((x) => x.version !== 93 && x.version !== 1401)
  const value = (db: Db, key: string) => {
    const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(key)
    return row ? JSON.parse(String(row.value)) : undefined
  }
  const upgrade = (quality: unknown, language?: string) => {
    const db = openDatabase(':memory:')
    migrate(db, before)
    db.prepare("INSERT INTO settings (key, value) VALUES ('quality', ?)").run(JSON.stringify(quality))
    if (language) db.prepare("INSERT INTO settings (key, value) VALUES ('language', ?)").run(JSON.stringify(language))
    expect(migrate(db).applied).toEqual([93, 1401])
    return { languages: value(db, 'languages'), quality: value(db, 'quality') }
  }
  const video = { mode: 'default', codecProfile: 'default' }

  it('turns the language to hear into the must-have one played first, and also-keep into nice-to-have ones', () => {
    const { languages, quality } = upgrade({ audio: 'fr', subtitles: 'none', extraLanguages: 'never', alsoKeep: ['en', 'fr', 'de'], unsure: 'best', video })
    expect(languages).toEqual({
      audio: [
        { lang: 'fr', need: 'must' },
        { lang: 'en', need: 'nice' },
        { lang: 'de', need: 'nice' }
      ],
      playsFirst: 'fr',
      subtitles: [],
      extraLanguages: 'never'
    })
    expect(quality).toEqual({ unsure: 'best', video })
  })

  it('turns "my language" subtitles into the saved app language, English when none was saved', () => {
    expect(upgrade({ audio: 'original', subtitles: 'mine', extraLanguages: 'ask', alsoKeep: [] }, 'nl').languages).toEqual({
      audio: [{ lang: 'original', need: 'must' }],
      playsFirst: 'original',
      subtitles: ['nl'],
      extraLanguages: 'ask'
    })
    expect(upgrade({ audio: 'original', subtitles: 'mine' }).languages.subtitles).toEqual(['en'])
    expect(upgrade({ subtitles: 'de' }).languages).toEqual({ audio: [{ lang: 'original', need: 'must' }], playsFirst: 'original', subtitles: ['de'], extraLanguages: 'ask' })
  })

  it('writes nothing when no language choice was saved, and leaves the other quality settings alone', () => {
    const { languages, quality } = upgrade({ unsure: 'ask', video })
    expect(languages).toBeUndefined()
    expect(quality).toEqual({ unsure: 'ask', video })
  })

  it('is fine on a database with no saved quality at all', () => {
    const db = openDatabase(':memory:')
    migrate(db, before)
    expect(() => migrate(db)).not.toThrow()
    expect(value(db, 'languages')).toBeUndefined()
  })
})

describe('2100 books', () => {
  const now = '2026-12-01T00:00:00Z'
  const upgraded = () => {
    const db = openDatabase(':memory:')
    migrate(
      db,
      loadMigrations().filter((x) => x.version !== 2100)
    )
    db.exec(`
      INSERT INTO downloads (id, title, media, target, method, state, position, created_at, updated_at)
        VALUES (1, 'Numb', 'music', '{"kind":"song"}', 'ytmusic', 'done', 1, '${now}', '${now}');
      INSERT INTO download_items (id, download_id, item_kind, title, state) VALUES (7, 1, 'song', 'Numb', 'pending');
      INSERT INTO history (id, item_kind, tmdb_id, title, method, dest_path, download_id, downloaded_at)
        VALUES (3, 'movie', 693134, 'Dune', 'debrid', '/m/dune.mkv', 1, '${now}');
      INSERT INTO search_history (kind, query, folded, used) VALUES ('tv', 'The Bear', 'the bear', 5);
    `)
    expect(migrate(db).applied).toEqual([2100])
    return db
  }

  it('keeps every row, and the items of a download', () => {
    const db = upgraded()
    expect(db.prepare('SELECT media, method, login_asked FROM downloads').all()).toEqual([{ media: 'music', method: 'ytmusic', login_asked: 0 }])
    expect(db.prepare('SELECT id, download_id, item_kind, book_id FROM download_items').all()).toEqual([
      { id: 7, download_id: 1, item_kind: 'song', book_id: null }
    ])
    expect(db.prepare('SELECT id, item_kind, tmdb_id, method, download_id FROM history').all()).toEqual([
      { id: 3, item_kind: 'movie', tmdb_id: 693134, method: 'debrid', download_id: 1 }
    ])
    expect(db.prepare('SELECT * FROM search_history').all()).toEqual([{ kind: 'tv', query: 'The Bear', folded: 'the bear', used: 5 }])
    expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([])
  })

  it('takes a book, refuses an unknown kind, and still removes the items with their download', () => {
    const db = upgraded()
    db.exec(`
      INSERT INTO downloads (id, title, media, target, method, state, position, created_at, updated_at)
        VALUES (2, 'Emma', 'book', '{"kind":"book"}', 'zlibrary', 'waiting', 2, '${now}', '${now}');
      INSERT INTO download_items (download_id, item_kind, book_id, title, state) VALUES (2, 'book', 'ol:OL66554W', 'Emma', 'pending');
      INSERT INTO search_history (kind, query, folded, used) VALUES ('books', 'Emma', 'emma', 6);
    `)
    expect(() => db.exec("UPDATE downloads SET media = 'game' WHERE id = 2")).toThrow(/CHECK constraint/)
    expect(() =>
      db.exec(`INSERT INTO history (item_kind, title, method, dest_path, downloaded_at) VALUES ('book', 'Emma', 'zlibrary', '/b/e.epub', '${now}')`)
    ).toThrow(/CHECK constraint/)
    db.exec('DELETE FROM downloads')
    expect(db.prepare('SELECT COUNT(*) AS n FROM download_items').get()).toEqual({ n: 0 })
  })
})

describe('collectMigrations', () => {
  it('sorts by version', () => {
    const list = collectMigrations({ './migrations/0300_c.ts': m(300, 'c', 'SELECT 1'), './migrations/0001_a.ts': m(1, 'a', 'SELECT 1') })
    expect(list.map((x) => x.version)).toEqual([1, 300])
  })

  it('rejects a file whose name and contents disagree', () => {
    expect(() => collectMigrations({ './migrations/0002_b.ts': m(3, 'b', 'SELECT 1') })).toThrow(/does not match its file name/)
  })

  it('rejects two migrations with the same version', () => {
    expect(() =>
      collectMigrations({ './migrations/0002_b.ts': m(2, 'b', 'SELECT 1'), './x/0002_b.ts': m(2, 'b', 'SELECT 1') })
    ).toThrow(/share version 2/)
  })

  it('rejects badly named files and empty SQL', () => {
    expect(() => collectMigrations({ './migrations/2_b.ts': m(2, 'b', 'SELECT 1') })).toThrow(/NNNN_snake_name/)
    expect(() => collectMigrations({ './migrations/0002_b.ts': m(2, 'b', '  ') })).toThrow(/no SQL/)
  })
})

describe('transaction', () => {
  it('commits on success and rolls back on throw', () => {
    const db = openDatabase(':memory:')
    db.exec('CREATE TABLE t (x)')
    transaction(db, () => db.prepare('INSERT INTO t VALUES (1)').run())
    expect(() =>
      transaction(db, () => {
        db.prepare('INSERT INTO t VALUES (2)').run()
        throw new Error('boom')
      })
    ).toThrow('boom')
    expect(db.prepare('SELECT x FROM t').all()).toEqual([{ x: 1 }])
  })
})
