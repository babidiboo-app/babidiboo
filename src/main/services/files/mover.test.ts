import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'
import type * as fsPromises from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import type { Db } from '../../db/database'
import { naming } from './index'
import { createFileMover } from './mover'

// rename is wrapped so one test can make it fail like a move across two disks does.
const fsCalls = vi.hoisted(() => ({ failNextRename: null as NodeJS.ErrnoException | null }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fsPromises>()
  return {
    ...actual,
    rename: async (from: string, to: string) => {
      const failure = fsCalls.failNextRename
      if (failure) {
        fsCalls.failNextRename = null
        throw failure
      }
      return actual.rename(from, to)
    }
  }
})

let root: string
let db: Db

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-mover-'))
  db = createTestDb()
})
afterEach(async () => {
  fsCalls.failNextRename = null
  await rm(root, { recursive: true, force: true })
})

const pendingCount = () => Number(db.prepare('SELECT COUNT(*) AS n FROM pending_moves').get()?.n)

async function source(name: string, content = 'bytes'): Promise<string> {
  const path = join(root, 'hidden', name)
  await mkdir(join(root, 'hidden'), { recursive: true })
  await writeFile(path, content)
  return path
}

describe('place', () => {
  it('moves the file into a folder that did not exist and leaves no pending record', async () => {
    const from = await source('a.mkv', 'movie')
    const to = join(root, 'Movies', 'Dune (2024)', 'Dune (2024).mkv')
    await createFileMover(db).place(from, to, false)
    expect(await readFile(to, 'utf8')).toBe('movie')
    expect(existsSync(from)).toBe(false)
    expect(pendingCount()).toBe(0)
  })

  it('copies and keeps the original when asked to keep it', async () => {
    const from = await source('a.flac', 'music')
    const to = join(root, 'Music', 'a.flac')
    await createFileMover(db).place(from, to, true)
    expect(await readFile(to, 'utf8')).toBe('music')
    expect(await readFile(from, 'utf8')).toBe('music')
  })

  it('writes the pending record before moving and ties it to the item', async () => {
    const from = await source('a.mkv')
    const to = join(root, 'out', 'a.mkv')
    db.prepare("INSERT INTO downloads (title, media, target, method, state, position, created_at, updated_at) VALUES ('t','movie','{}','torrent','waiting',1,'x','x')").run()
    db.prepare("INSERT INTO download_items (download_id, item_kind, title, state) VALUES (1,'movie','t','pending')").run()
    let seen: unknown
    const mover = createFileMover(db)
    const place = mover.place(from, to, false, 1)
    seen = db.prepare('SELECT download_item_id, source_path, dest_path, mode FROM pending_moves').get()
    await place
    expect(seen).toMatchObject({ download_item_id: 1, source_path: from, dest_path: to, mode: 'move' })
  })

  it('finishes a move across two disks by copying under a part name, then renaming', async () => {
    const from = await source('a.mkv', 'big')
    const to = join(root, 'other-disk', 'a.mkv')
    fsCalls.failNextRename = Object.assign(new Error('cross-device'), { code: 'EXDEV' })
    await createFileMover(db).place(from, to, false)
    expect(await readFile(to, 'utf8')).toBe('big')
    expect(existsSync(from)).toBe(false)
    expect(await readdir(join(root, 'other-disk'))).toEqual(['a.mkv'])
  })

  it('fails when the source is gone, leaving nothing behind', async () => {
    const to = join(root, 'out', 'a.mkv')
    await expect(createFileMover(db).place(join(root, 'nope.mkv'), to, false)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(existsSync(to)).toBe(false)
    expect(pendingCount()).toBe(0)
  })

  it('does not leave a half-written part file when the copy fails', async () => {
    const from = await source('a.mkv')
    const to = join(root, 'out', 'a.mkv')
    // The first rename fails with something other than EXDEV: surfaced as is.
    fsCalls.failNextRename = Object.assign(new Error('no permission'), { code: 'EACCES' })
    await expect(createFileMover(db).place(from, to, false)).rejects.toMatchObject({ code: 'EACCES' })
    expect(existsSync(from)).toBe(true)
    expect(existsSync(to)).toBe(false)
    expect(pendingCount()).toBe(0)
  })
})

describe('resume (the app closed during a move)', () => {
  const crashedMove = (from: string, to: string, mode: 'move' | 'copy') =>
    db.prepare("INSERT INTO pending_moves (source_path, dest_path, mode, created_at) VALUES (?, ?, ?, 'x')").run(from, to, mode)

  it('finishes a move that had not started', async () => {
    const from = await source('a.mkv', 'movie')
    const to = join(root, 'Movies', 'a.mkv')
    crashedMove(from, to, 'move')
    await createFileMover(db).resume()
    expect(await readFile(to, 'utf8')).toBe('movie')
    expect(existsSync(from)).toBe(false)
    expect(pendingCount()).toBe(0)
  })

  it('redoes a copy that stopped half way, replacing the stale part file', async () => {
    const from = await source('a.flac', 'whole')
    const to = join(root, 'Music', 'a.flac')
    await mkdir(join(root, 'Music'), { recursive: true })
    await writeFile(to + '.babidiboo-part', 'who')
    crashedMove(from, to, 'copy')
    await createFileMover(db).resume()
    expect(await readFile(to, 'utf8')).toBe('whole')
    expect(await readdir(join(root, 'Music'))).toEqual(['a.flac'])
    expect(await readFile(from, 'utf8')).toBe('whole')
  })

  it('drops the record of a move whose file already arrived', async () => {
    const to = join(root, 'Movies', 'a.mkv')
    await mkdir(join(root, 'Movies'), { recursive: true })
    await writeFile(to, 'done')
    crashedMove(join(root, 'hidden', 'a.mkv'), to, 'move')
    await createFileMover(db).resume()
    expect(await readFile(to, 'utf8')).toBe('done')
    expect(pendingCount()).toBe(0)
  })

  it('drops the record when both ends are gone, and still handles the other records', async () => {
    const from = await source('b.mkv', 'b')
    const to = join(root, 'Movies', 'b.mkv')
    crashedMove(join(root, 'gone.mkv'), join(root, 'Movies', 'gone.mkv'), 'move')
    crashedMove(from, to, 'move')
    await createFileMover(db).resume()
    expect(await readFile(to, 'utf8')).toBe('b')
    expect(pendingCount()).toBe(0)
  })

  it('keeps the record of a move that fails for another reason, and reports it', async () => {
    const from = await source('a.mkv')
    crashedMove(from, join(root, 'Movies', 'a.mkv'), 'move')
    fsCalls.failNextRename = Object.assign(new Error('read-only'), { code: 'EROFS' })
    await expect(createFileMover(db).resume()).rejects.toMatchObject({ code: 'EROFS' })
    expect(pendingCount()).toBe(1)
    await createFileMover(db).resume()
    expect(pendingCount()).toBe(0)
  })
})

describe('destination', () => {
  it('puts a name inside the folder of its kind of media', () => {
    const folders = { movies: join(root, 'M'), tv: join(root, 'T'), music: join(root, 'U'), books: join(root, 'B') }
    const mover = createFileMover(db)
    expect(mover.destination(folders, 'movie', 'x/y.mkv')).toBe(join(root, 'M', 'x', 'y.mkv'))
    expect(mover.destination(folders, 'tv', 'x/y.mkv')).toBe(join(root, 'T', 'x', 'y.mkv'))
    expect(mover.destination(folders, 'music', 'x/y.mp3')).toBe(join(root, 'U', 'x', 'y.mp3'))
    expect(mover.destination(folders, 'book', 'x/y.epub')).toBe(join(root, 'B', 'x', 'y.epub'))
  })

  it('joins with backslashes on Windows, whatever the separators of the name', () => {
    const folders = { movies: 'C:\\Users\\user\\Videos\\Movies', tv: 'D:\\Series', music: '\\\\nas\\music', books: 'D:\\Books' }
    const mover = createFileMover(db, win32)
    expect(mover.destination(folders, 'movie', 'x/y.mkv')).toBe('C:\\Users\\user\\Videos\\Movies\\x\\y.mkv')
    expect(mover.destination(folders, 'tv', 'Show/Season 01/e.mkv')).toBe('D:\\Series\\Show\\Season 01\\e.mkv')
    expect(mover.destination(folders, 'music', 'A/B/01 - c.mp3')).toBe('\\\\nas\\music\\A\\B\\01 - c.mp3')
  })

  it('maps a title with a colon to a legal Windows path', () => {
    const mover = createFileMover(db, win32)
    const folders = { movies: 'C:\\Users\\user\\Videos\\Movies', tv: 'D:\\Series', music: 'E:\\Music', books: 'D:\\Books' }
    const relative = naming.movie({ title: 'Mission: Impossible', year: 1996, tmdbId: 954, quality: ['1080p'], group: 'GRP', extension: 'mkv' })
    const destination = mover.destination(folders, 'movie', relative)
    expect(destination).toBe(
      'C:\\Users\\user\\Videos\\Movies\\Mission Impossible (1996)\\Mission Impossible (1996) {tmdb-954} 1080p-GRP.mkv'
    )
    // The only colon is the drive's.
    expect(destination.indexOf(':')).toBe(1)
    expect(destination.lastIndexOf(':')).toBe(1)
  })
})
