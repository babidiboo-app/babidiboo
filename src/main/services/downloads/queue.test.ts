import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import type { BookKind, DownloadRow, GrabTarget, LanguageRequest } from '@shared/types'
import type { EventMap } from '@shared/ipc/events'
import { isAppError } from '@shared/errors'
import { openDatabase, type Db } from '../../db/database'
import { loadMigrations, migrate } from '../../db/migrate'
import { createEventBus } from '../../app/events'
import { naming as realNaming, type Naming } from '../files'
import { createFileMover, type ItemMover } from '../files/mover'
import type { ServiceDeps } from '../deps'
import type { RunProcess } from '../audio/process'
import { createDownloadsService, type DownloadsQueue } from './index'
import {
  DailyLimit,
  MethodFailure,
  type ChosenRelease,
  type DownloadJob,
  type DownloadMethod,
  type EnqueueRequest,
  type FetchedFile,
  type MethodProgress,
  type MusicFallback,
  type MusicFallbackAnswer,
  type PlacedFile
} from './types'

// ── fakes ───────────────────────────────────────────────────────────────────

const clean = (s: string) => s.replace(/[:?*"<>|/]/g, '')
const pad = (n: number) => String(n).padStart(2, '0')
const fakeNaming: Naming = {
  movie: (i) => `${clean(i.title)} (${i.year})/${clean(i.title)} (${i.year}) ${i.quality.join(' ')}-${i.group}.${i.extension}`,
  episode: (i) =>
    `${i.showTitle} (${i.showYear})/Season ${pad(i.season)}/${i.showTitle} S${pad(i.season)}E${pad(i.episode)} ${i.quality.join(' ')}.${i.extension}`,
  song: (i) => `${i.artist}/${i.album}/${pad(i.trackNumber ?? 0)} ${i.title}.${i.extension}`,
  book: realNaming.book,
  bookVolume: realNaming.bookVolume
}
const fakeParse = () => ({ title: 'x', resolution: '1080p', source: 'WEB-DL', codec: 'x264', group: 'NTb' })

interface Call {
  job: DownloadJob
  report: (p: MethodProgress) => void
  signal: AbortSignal
  /** Writes one file per item (in `dir`, default the job's work folder; `content` in each) and resolves the fetch. */
  finish: (dir?: string, content?: string) => Promise<FetchedFile[]>
  /** Resolves with these files for every item, each holding its own name; an item that is one part gets only that one. */
  finishAudio: (names: string[]) => Promise<void>
  fail: (error: unknown) => void
}

interface FakeMethod extends DownloadMethod {
  calls: Call[]
  discards: DownloadJob[]
  placed: { job: DownloadJob; placed: PlacedFile[] }[]
  /** Next fetch answers right away with files for every item. */
  auto(): void
  /** Next fetch fails right away with this. */
  failWith(error: unknown): void
}

async function writeItems(job: DownloadJob, dir: string, content?: string): Promise<FetchedFile[]> {
  await mkdir(dir, { recursive: true })
  return Promise.all(
    job.items.map(async (item) => {
      const path = join(dir, `item-${item.itemId}.${item.kind === 'song' ? 'mp3' : item.kind === 'book' ? 'epub' : 'mkv'}`)
      await writeFile(path, content ?? `data-${item.itemId}`)
      return { itemId: item.itemId, path }
    })
  )
}

function fakeMethod(kind: DownloadMethod['kind'] = 'torrent'): FakeMethod {
  let mode: { type: 'manual' } | { type: 'auto' } | { type: 'fail'; error: unknown } = { type: 'manual' }
  const method: FakeMethod = {
    kind,
    calls: [],
    discards: [],
    placed: [],
    auto: () => {
      mode = { type: 'auto' }
    },
    failWith: (error) => {
      mode = { type: 'fail', error }
    },
    fetch(job, report, signal) {
      if (mode.type === 'auto') return writeItems(job, job.workDir)
      if (mode.type === 'fail') return Promise.reject(mode.error)
      return new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')))
        method.calls.push({
          job,
          report,
          signal,
          finish: async (dir, content) => {
            const files = await writeItems(job, dir ?? job.workDir, content)
            resolve(files)
            return files
          },
          finishAudio: async (names) => {
            await mkdir(job.workDir, { recursive: true })
            await Promise.all(names.map((name) => writeFile(join(job.workDir, name), name)))
            resolve(
              job.items.flatMap(({ itemId, book }) =>
                names.filter((_, i) => book?.part === undefined || book.part === i + 1).map((name) => ({ itemId, path: join(job.workDir, name) }))
              )
            )
          },
          fail: reject
        })
      })
    },
    discard: async (job) => {
      method.discards.push(job)
    },
    afterPlaced: async (job, placed) => {
      method.placed.push({ job, placed })
    }
  }
  return method
}

const movieTarget = (tmdbId: number): GrabTarget => ({ kind: 'movie', tmdbId })

function movieRequest(tmdbId = 693134, over: Partial<EnqueueRequest> = {}): EnqueueRequest {
  return {
    title: 'Dune: Part Two (2024)',
    media: 'movie',
    target: movieTarget(tmdbId),
    method: 'torrent',
    release: {
      source: 'torrent',
      rawName: 'Dune.Part.Two.2024.1080p.WEB-DL-NTb',
      site: '1337x',
      magnet: 'magnet:?xt=urn:btih:abc',
      torrentUrl: null,
      infohash: 'abc',
      private: false,
      sizeBytes: 1_000_000
    },
    items: [{ kind: 'movie', title: 'Dune: Part Two', fileIndex: 0, tmdbId, year: 2024 }],
    ...over
  }
}

function seasonRequest(episodes = 3): EnqueueRequest {
  return {
    title: 'The Bear — Season 2',
    media: 'tv',
    target: { kind: 'season', tmdbId: 136315, season: 2 },
    method: 'torrent',
    release: {
      source: 'torrent',
      rawName: 'The.Bear.S02.1080p.WEB-DL-NTb',
      site: '1337x',
      magnet: null,
      torrentUrl: 'https://example.test/bear.torrent',
      infohash: 'def',
      private: true,
      sizeBytes: null
    },
    items: Array.from({ length: episodes }, (_, n) => ({
      kind: 'episode' as const,
      title: `Episode ${n + 1}`,
      fileIndex: n,
      tmdbId: 136315,
      season: 2,
      episode: n + 1,
      showTitle: 'The Bear',
      showYear: 2022
    }))
  }
}

function albumRequest(): EnqueueRequest {
  return {
    title: 'Linkin Park — Meteora',
    media: 'music',
    target: { kind: 'album', albumId: 'alb-1' },
    method: 'ytmusic',
    release: { source: 'youtubeMusic', videoId: 'v1', title: 'Meteora', durationSeconds: 100 },
    items: [1, 2].map((n) => ({
      kind: 'song' as const,
      title: `Track ${n}`,
      fileIndex: null,
      recordingId: `rec-${n}`,
      albumId: 'alb-1',
      artist: 'Linkin Park',
      album: 'Meteora',
      year: 2003,
      trackNumber: n
    }))
  }
}

const zlibraryCopy = (id: string): ChosenRelease => ({
  source: 'zlibrary',
  id,
  hash: `h${id}`,
  dl: `/dl/${id}`,
  title: 'Dune',
  author: 'Frank Herbert',
  extension: 'epub',
  sizeBytes: 1_000,
  md5: null
})
const bookTorrent: ChosenRelease = {
  source: 'torrent',
  rawName: 'Frank Herbert - Dune (epub)',
  site: 'Knaben',
  magnet: 'magnet:?xt=urn:btih:b00',
  torrentUrl: null,
  infohash: 'b00',
  private: false,
  sizeBytes: 1_000
}

function bookRequest(fallbacks: ChosenRelease[] = [], over: Partial<EnqueueRequest> = {}): EnqueueRequest {
  return {
    title: 'Dune',
    media: 'book',
    target: { kind: 'book', bookId: 'ol:OL893415W' },
    method: 'zlibrary',
    release: zlibraryCopy('1'),
    fallbacks,
    items: [
      {
        kind: 'book',
        title: 'Dune',
        fileIndex: null,
        bookId: 'ol:OL893415W',
        bookKind: 'book' as BookKind,
        authors: ['Frank Herbert'],
        year: 1965,
        bookTitles: ['Dune']
      }
    ],
    ...over
  }
}

function volumeRequest(volume: number, title: string): EnqueueRequest {
  return bookRequest([], {
    title: `Berserk — Volume ${volume}`,
    target: { kind: 'bookVolume', bookId: 'al:30002', volume },
    items: [
      { kind: 'book', title, fileIndex: null, bookId: 'al:30002', bookKind: 'manga', authors: ['Kentaro Miura'], series: 'Berserk', volume, bookTitles: ['Berserk'] }
    ]
  })
}

// ── harness ─────────────────────────────────────────────────────────────────

let root: string
let db: Db
let emitted: { event: string; payload: unknown }[]
let seeding: string
let services: DownloadsQueue[]
/** Shared by every service of a test, as the saved settings are across a restart. */
let askZlibraryLogin: boolean

interface Build {
  methods?: DownloadMethod[]
  concurrency?: number
  mover?: ItemMover
  db?: Db
  /** Row-level network retries; none unless a test is about them, so a network failure fails the row at once. */
  networkRetryMs?: readonly number[]
  musicFallback?: MusicFallback
  /** ffmpeg for the picture check and fix (and the language step, never asking here); absent: no ffmpeg at all. */
  ffmpeg?: RunProcess
  vpnWarns?: () => Promise<boolean>
}

function build(options: Build = {}): DownloadsQueue {
  const events = createEventBus()
  events.subscribe((event, payload) => emitted.push({ event, payload }))
  const useDb = options.db ?? db
  const deps = {
    db: useDb,
    events,
    paths: { userData: join(root, 'userData'), seeding, bin: join(root, 'bin') },
    settings: {
      get: () => ({
        folders: { movies: join(root, 'Movies'), tv: join(root, 'TV'), music: join(root, 'Music'), books: join(root, 'Books') },
        books: { askZlibraryLogin },
        downloadMethod: 'torrent',
        debrid: { service: 'alldebrid' },
        language: 'en',
        languages: { extraLanguages: 'never' }
      }),
      update: (patch: { books: { askZlibraryLogin: boolean } }) => {
        askZlibraryLogin = patch.books.askZlibraryLogin
      }
    }
  } as unknown as ServiceDeps
  const service = createDownloadsService(deps, options.methods ?? [], {
    concurrency: options.concurrency,
    naming: fakeNaming,
    parse: fakeParse,
    mover: options.mover,
    networkRetryMs: options.networkRetryMs ?? [],
    musicFallback: options.musicFallback,
    vpnWarns: options.vpnWarns,
    tracks: options.ffmpeg ? { run: options.ffmpeg, ffmpeg: () => 'ffmpeg' } : undefined
  })
  services.push(service)
  return service
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-queue-'))
  seeding = join(root, 'seeding')
  db = createTestDb()
  emitted = []
  services = []
  askZlibraryLogin = true
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

const updates = (): DownloadRow[] =>
  emitted.filter((e) => e.event === 'downloads.updated').map((e) => e.payload as EventMap['downloads.updated'])
const removedIds = () => emitted.filter((e) => e.event === 'downloads.removed').map((e) => (e.payload as EventMap['downloads.removed']).id)
const row = (svc: DownloadsQueue, id: number) => svc.list().find((r) => r.id === id)
const state = (svc: DownloadsQueue, id: number) => row(svc, id)?.state
const dbRow = (id: number) => db.prepare('SELECT * FROM downloads WHERE id = ?').get(id)
const historyRows = () => db.prepare('SELECT * FROM history ORDER BY id').all()
// Relative paths with "/" whatever the platform's separator is, so expectations read the same everywhere.
const files = async (dir: string) => (existsSync(dir) ? (await readdir(dir, { recursive: true })).map((p) => p.split(sep).join('/')) : [])
const movieDest = (name = 'Dune Part Two (2024)/Dune Part Two (2024) 1080p WEBDL x264-NTb.mkv') =>
  join(root, 'Movies', name)

async function untilCalls(method: FakeMethod, count: number) {
  await vi.waitFor(() => expect(method.calls.length).toBeGreaterThanOrEqual(count))
}

/** Element `i` of a list the test knows is long enough. */
function nth<T>(list: readonly T[], i: number): T {
  const item = list[i]
  if (item === undefined) throw new Error(`expected an element at index ${i}, list has ${list.length}`)
  return item
}

/** Enqueues one movie per TMDB id, returning the download ids as a tuple. */
function enqueueMovies<T extends number[]>(svc: DownloadsQueue, ...tmdbIds: T): { [K in keyof T]: number } {
  return tmdbIds.map((tmdbId) => svc.enqueue(movieRequest(tmdbId))) as { [K in keyof T]: number }
}

/** Lets queued I/O callbacks run: a few trips through the event loop, no clock involved. */
async function settleMacrotasks() {
  for (let i = 0; i < 20; i++) await new Promise<void>((resolve) => setImmediate(resolve))
}

// ── tests ───────────────────────────────────────────────────────────────────

describe('a download from enqueue to done', () => {
  it('goes waiting → downloading → done, names and moves the file, and remembers it', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    expect(svc.list()).toMatchObject([{ id, title: 'Dune: Part Two (2024)', media: 'movie', state: 'waiting', progress: 0, destPath: null }])

    svc.start()
    await svc.settled()

    expect(updates().map((u) => [u.state, u.stage])).toEqual([
      ['waiting', null],
      ['downloading', 'resolving'],
      ['downloading', 'moving'],
      ['done', null]
    ])
    const done = row(svc, id)!
    expect(done).toMatchObject({ state: 'done', progress: 1, stage: null, failure: null })
    expect(done.finishedAt).not.toBeNull()
    expect(await readFile(movieDest(), 'utf8')).toMatch(/^data-/)
    expect(done.destPath).toBe(join(root, 'Movies', 'Dune Part Two (2024)'))
    // Open folder shows the movie file itself selected inside its folder.
    expect(await svc.revealPathOf(id)).toBe(movieDest())
    // The hidden work folder is gone once its file was moved out.
    expect(existsSync(join(root, 'userData', 'staging', String(id)))).toBe(false)
    expect(historyRows()).toMatchObject([
      {
        item_kind: 'movie',
        tmdb_id: 693134,
        title: 'Dune: Part Two',
        release_name: 'Dune.Part.Two.2024.1080p.WEB-DL-NTb',
        site: '1337x',
        infohash: 'abc',
        method: 'torrent',
        dest_path: movieDest(),
        download_id: id
      }
    ])
  })

  it('hands the method the job it needs: work folder, items, no earlier state on a first start', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(seasonRequest(2))
    svc.start()
    await untilCalls(method, 1)
    const job = nth(method.calls, 0).job
    expect(job).toMatchObject({
      downloadId: id,
      title: 'The Bear — Season 2',
      media: 'tv',
      target: { kind: 'season', tmdbId: 136315, season: 2 },
      methodState: null,
      workDir: join(root, 'userData', 'staging', String(id))
    })
    // What file matching needs rides along, so torrent and debrid pick the same files from a pack.
    expect(job.items).toMatchObject([
      { kind: 'episode', title: 'Episode 1', season: 2, episode: 1, fileIndex: 0 },
      { kind: 'episode', title: 'Episode 2', season: 2, episode: 2, fileIndex: 1 }
    ])
    await nth(method.calls, 0).finish()
    await svc.settled()
  })

  it('leaves nothing of a pack behind: files the method wrote that nobody asked for go with the work folder', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(seasonRequest(1))
    svc.start()
    await untilCalls(method, 1)
    const work = nth(method.calls, 0).job.workDir
    // An empty placeholder for an unwanted episode (the torrent engine makes one per file) and a stray extra.
    await mkdir(join(work, 'Pack'), { recursive: true })
    await writeFile(join(work, 'Pack', 'Show.S02E07.mkv'), '')
    await writeFile(join(work, 'Pack', 'Show.S02.nfo'), 'x')
    await nth(method.calls, 0).finish()
    await svc.settled()

    expect(row(svc, id)).toMatchObject({ state: 'done' })
    expect(existsSync(work)).toBe(false)
    const library = await readdir(join(root, 'TV'), { recursive: true })
    expect(library.filter((name) => /\.(mkv|nfo)$/.test(name))).toHaveLength(1) // the one wanted episode, nothing from the pack
  })

  it('does nothing before start()', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    svc.enqueue(movieRequest())
    await Promise.resolve()
    expect(nth(svc.list(), 0).state).toBe('waiting')
    expect(method.calls).toHaveLength(0)
  })

  it('makes a whole season one row, names every episode, and shows the first episode in the season folder', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(seasonRequest(3))
    svc.start()
    await svc.settled()
    const season = join(root, 'TV', 'The Bear (2022)', 'Season 02')
    expect((await files(season)).sort()).toEqual([
      'The Bear S02E01 1080p WEBDL x264.mkv',
      'The Bear S02E02 1080p WEBDL x264.mkv',
      'The Bear S02E03 1080p WEBDL x264.mkv'
    ])
    expect(svc.list()).toHaveLength(1)
    expect(await svc.revealPathOf(id)).toBe(join(season, 'The Bear S02E01 1080p WEBDL x264.mkv'))
    expect(historyRows()).toHaveLength(3)
    expect(historyRows()).toMatchObject([
      { item_kind: 'episode', tmdb_id: 136315, season: 2, episode: 1 },
      { item_kind: 'episode', season: 2, episode: 2 },
      { item_kind: 'episode', season: 2, episode: 3 }
    ])
  })

  it('names songs without a release and files them under artist and album', async () => {
    const method = fakeMethod('ytmusic')
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(albumRequest())
    svc.start()
    await svc.settled()
    expect((await files(join(root, 'Music'))).sort()).toEqual(['Linkin Park', 'Linkin Park/Meteora', 'Linkin Park/Meteora/01 Track 1.mp3', 'Linkin Park/Meteora/02 Track 2.mp3'])
    expect(await svc.revealPathOf(id)).toBe(join(root, 'Music', 'Linkin Park', 'Meteora', '01 Track 1.mp3'))
    expect(historyRows()).toMatchObject([
      { item_kind: 'song', recording_id: 'rec-1', album_id: 'alb-1', release_name: null, method: 'ytmusic' },
      { item_kind: 'song', recording_id: 'rec-2', album_id: 'alb-1' }
    ])
  })

  it('never overwrites a file already there: getting it again adds a number', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    svc.enqueue(movieRequest())
    svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    expect((await files(join(root, 'Movies', 'Dune Part Two (2024)'))).sort()).toEqual([
      'Dune Part Two (2024) 1080p WEBDL x264-NTb (2).mkv',
      'Dune Part Two (2024) 1080p WEBDL x264-NTb.mkv'
    ])
  })

  it('keeps the original when it lives in the hidden seeding folder (copy, not move)', async () => {
    const method = fakeMethod('torrent')
    const svc = build({ methods: [method] })
    svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(method, 1)
    const file = nth(await nth(method.calls, 0).finish(seeding), 0)
    await svc.settled()
    expect(await readFile(file.path, 'utf8')).toMatch(/^data-/)
    expect(existsSync(movieDest())).toBe(true)
    expect(nth(method.placed, 0).placed).toMatchObject([{ from: file.path, to: movieDest(), kept: true }])
  })

  it('tells the method where each file went, and a failing hook does not fail the download', async () => {
    const method = fakeMethod()
    method.auto()
    method.afterPlaced = vi.fn().mockRejectedValue(new Error('engine down'))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    expect(state(svc, id)).toBe('done')
    expect(method.afterPlaced).toHaveBeenCalledWith(
      expect.objectContaining({ downloadId: id }),
      [expect.objectContaining({ to: movieDest(), kept: false })]
    )
  })
})

describe('enqueue', () => {
  it('rejects what cannot be named, before anything downloads', () => {
    const svc = build({ methods: [fakeMethod()] })
    const noYear = movieRequest()
    delete noYear.items[0]?.year
    expect(() => svc.enqueue(noYear)).toThrow(/year/)
    const noShow = seasonRequest(1)
    delete noShow.items[0]?.showTitle
    expect(() => svc.enqueue(noShow)).toThrow(/showTitle/)
    expect(() => svc.enqueue(movieRequest(1, { items: [] }))).toThrow(/at least one/)
    expect(() => svc.enqueue(movieRequest(1, { method: 'debrid' }))).toThrow(/debrid/)
    expect(svc.list()).toEqual([])
    try {
      svc.enqueue(noYear)
    } catch (error) {
      expect(isAppError(error) && error.code).toBe('INVALID_REQUEST')
    }
  })

  it('records the debrid service the row was queued for', () => {
    const svc = build({ methods: [fakeMethod('debrid'), fakeMethod('torrent')] })
    const debrid = svc.enqueue(movieRequest(1, { method: 'debrid' }))
    const torrent = svc.enqueue(movieRequest(2))
    expect(row(svc, debrid)?.service).toBe('alldebrid')
    expect(row(svc, torrent)?.service).toBeNull()
  })

  it('keeps the languages a download was asked for on its row; none when it was asked for none', () => {
    const svc = build({ methods: [fakeMethod('torrent')] })
    const languages: LanguageRequest = { audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'nice' }], playsFirst: 'en', subtitles: ['fr'] }
    const asked = svc.enqueue(movieRequest(1, { languages }))
    const plain = svc.enqueue(movieRequest(2))
    expect(row(svc, asked)?.languages).toEqual(languages)
    expect(row(svc, plain)?.languages).toBeNull()
  })

  it('dispatches to the method of the row’s kind', async () => {
    const torrent = fakeMethod('torrent')
    const debrid = fakeMethod('debrid')
    const music = fakeMethod('ytmusic')
    ;[torrent, debrid, music].forEach((m) => m.auto())
    const svc = build({ methods: [torrent, debrid, music], concurrency: 3 })
    svc.enqueue(movieRequest(1, { method: 'debrid' }))
    svc.enqueue(albumRequest())
    svc.start()
    await svc.settled()
    expect(svc.list().map((r) => r.state)).toEqual(['done', 'done'])
    expect(db.prepare('SELECT method FROM history ORDER BY method').all()).toMatchObject([
      { method: 'debrid' },
      { method: 'ytmusic' },
      { method: 'ytmusic' }
    ])
  })
})

describe('isQueued', () => {
  it('is true while a grab of the same target waits, downloads or is paused, and false once it ended', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest(7))
    expect(svc.isQueued({ kind: 'movie', tmdbId: 7 })).toBe(true)
    expect(svc.isQueued({ kind: 'movie', tmdbId: 8 })).toBe(false)
    expect(svc.isQueued({ kind: 'show', tmdbId: 7 })).toBe(false)
    svc.start()
    await untilCalls(method, 1)
    expect(svc.isQueued({ kind: 'movie', tmdbId: 7 })).toBe(true)
    svc.pause(id)
    expect(svc.isQueued({ kind: 'movie', tmdbId: 7 })).toBe(true)
    svc.resume(id)
    await vi.waitFor(() => expect(method.calls).toHaveLength(2))
    await nth(method.calls, 1).finish()
    await svc.settled()
    expect(svc.isQueued({ kind: 'movie', tmdbId: 7 })).toBe(false)
  })

  it('matches seasons and episodes exactly and is false after a failure', async () => {
    const method = fakeMethod()
    method.failWith(new MethodFailure('noSource', 'none'))
    const svc = build({ methods: [method] })
    svc.enqueue(seasonRequest(1))
    expect(svc.isQueued({ kind: 'season', tmdbId: 136315, season: 2 })).toBe(true)
    expect(svc.isQueued({ kind: 'season', tmdbId: 136315, season: 3 })).toBe(false)
    expect(svc.isQueued({ kind: 'episode', tmdbId: 136315, season: 2, episode: 1 })).toBe(false)
    svc.start()
    await svc.settled()
    expect(svc.isQueued({ kind: 'season', tmdbId: 136315, season: 2 })).toBe(false)
  })

  it('logs a failure with the download, the method, the site and the cause', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const method = fakeMethod()
    method.failWith(new MethodFailure('noSource', 'The torrent file could not be fetched (HTTP 403)'))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(seasonRequest(1))
    svc.start()
    await svc.settled()
    const lines = warn.mock.calls.map((args) => String(args[0])).filter((line) => line.startsWith('[downloads]'))
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(new RegExp(`^\\[downloads\\] #${id} failed: noSource; tv ".+" via torrent from site 1337x; cause: MethodFailure \\[noSource\\]: The torrent file could not be fetched \\(HTTP 403\\)$`))
  })
})

describe('order and parallel slots', () => {
  it('starts rows in the order they were queued, no more than the slots allow', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 2 })
    const [a, b, c] = enqueueMovies(svc, 1, 2, 3)
    svc.start()
    await untilCalls(method, 2)
    expect([a, b, c].map((id) => state(svc, id))).toEqual(['downloading', 'downloading', 'waiting'])
    expect(method.calls.map((call) => call.job.downloadId).sort()).toEqual([a, b])

    await nth(method.calls.filter((call) => call.job.downloadId === a), 0).finish()
    await untilCalls(method, 3)
    expect(nth(method.calls, 2).job.downloadId).toBe(c)
    expect([a, b, c].map((id) => state(svc, id))).toEqual(['done', 'downloading', 'downloading'])
    for (const id of [b, c]) await nth(method.calls.filter((call) => call.job.downloadId === id), 0).finish()
    await svc.settled()
  })

  it('runs one at a time when set to one slot', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b] = enqueueMovies(svc, 1, 2)
    svc.start()
    await untilCalls(method, 1)
    await settleMacrotasks()
    expect(method.calls).toHaveLength(1)
    expect(state(svc, b)).toBe('waiting')
    await nth(method.calls, 0).finish()
    await untilCalls(method, 2)
    expect(nth(method.calls, 1).job.downloadId).toBe(b)
    await nth(method.calls, 1).finish()
    await svc.settled()
    expect(state(svc, a)).toBe('done')
  })
})

describe('progress', () => {
  it('sends at most four updates a second, only for 1 % steps or a new phase, and saves resume state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await vi.waitFor(() => expect(method.calls).toHaveLength(1))
    const { report } = nth(method.calls, 0)
    const seen = () => updates().filter((u) => u.id === id).map((u) => `${u.state}:${u.progress}:${u.stage}`)
    expect(seen()).toEqual(['waiting:0:null', 'downloading:0:resolving'])

    report({ progress: 0.5, stage: 'toService', methodState: { cursor: 1 } })
    report({ progress: 0.6, stage: 'toService', methodState: { cursor: 2 } })
    report({ progress: 0.7, stage: 'toService', methodState: { cursor: 3 } })
    expect(seen()).toHaveLength(2) // inside the 250 ms window: held back
    await vi.advanceTimersByTimeAsync(250)
    expect(seen().slice(2)).toEqual(['downloading:0.7:toService'])
    expect(dbRow(id)).toMatchObject({ progress: 0.7, method_state: '{"cursor":3}' })

    report({ progress: 0.704, stage: 'toService', methodState: { cursor: 4 } })
    await vi.advanceTimersByTimeAsync(300)
    expect(seen()).toHaveLength(3) // under 1 %: nothing sent…
    expect(dbRow(id)).toMatchObject({ progress: 0.704, method_state: '{"cursor":4}' }) // …but saved

    report({ progress: 0.704, stage: 'downloading' })
    await vi.advanceTimersByTimeAsync(300)
    expect(seen().slice(3)).toEqual(['downloading:0.704:downloading'])
    expect(dbRow(id)).toMatchObject({ method_state: '{"cursor":4}' }) // a report without state keeps the last one

    report({ progress: 0.9, stage: 'downloading' })
    await vi.advanceTimersByTimeAsync(300)
    report({ progress: 0.95, stage: 'downloading' })
    await vi.advanceTimersByTimeAsync(300)
    expect(seen().slice(4)).toEqual(['downloading:0.9:downloading', 'downloading:0.95:downloading'])
    vi.useRealTimers()
    await nth(method.calls, 0).finish()
    await svc.settled()
  })

  it('ignores a nonsense progress and clamps to 0–1', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(method, 1)
    nth(method.calls, 0).report({ progress: 0.3, stage: 'downloading' })
    nth(method.calls, 0).report({ progress: Number.NaN, stage: 'downloading' })
    expect(row(svc, id)?.progress).toBe(0.3)
    nth(method.calls, 0).report({ progress: 7, stage: 'downloading' })
    expect(row(svc, id)?.progress).toBe(1)
    await nth(method.calls, 0).finish()
    await svc.settled()
  })
})

describe('pause and resume', () => {
  it('stops the fetch, keeps the place and resumes with the saved state and the same items', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b] = enqueueMovies(svc, 1, 2)
    svc.start()
    await untilCalls(method, 1)
    nth(method.calls, 0).report({ progress: 0.4, stage: 'downloading', methodState: { piece: 12 } })

    svc.pause(a)
    expect(nth(method.calls, 0).signal.aborted).toBe(true)
    expect(row(svc, a)).toMatchObject({ state: 'paused', progress: 0.4 })
    expect(dbRow(a)).toMatchObject({ user_paused: 1, method_state: '{"piece":12}' })

    // The freed slot goes to the next row, not back to the paused one.
    await untilCalls(method, 2)
    expect(nth(method.calls, 1).job.downloadId).toBe(b)
    svc.resume(a)
    expect(state(svc, a)).toBe('waiting')
    await nth(method.calls, 1).finish()
    await untilCalls(method, 3)
    expect(nth(method.calls, 2).job).toMatchObject({ downloadId: a, methodState: { piece: 12 } })
    expect(dbRow(a)).toMatchObject({ user_paused: 0 })
    await nth(method.calls, 2).finish()
    await svc.settled()
    expect(state(svc, a)).toBe('done')
  })

  it('can pause a waiting row, which then never starts until resumed', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.pause(id)
    svc.start()
    await svc.settled()
    expect(state(svc, id)).toBe('paused')
    expect(updates().map((u) => u.state)).toEqual(['waiting', 'paused'])
    svc.resume(id)
    await svc.settled()
    expect(state(svc, id)).toBe('done')
  })

  it('resumes into its old place, ahead of rows queued later, even when resumed after them', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b, c] = enqueueMovies(svc, 1, 2, 3)
    svc.pause(a)
    svc.pause(c)
    svc.start()
    await untilCalls(method, 1)
    expect(nth(method.calls, 0).job.downloadId).toBe(b)
    svc.resume(c)
    svc.resume(a)
    await nth(method.calls, 0).finish()
    await untilCalls(method, 2)
    expect(nth(method.calls, 1).job.downloadId).toBe(a)
    await nth(method.calls, 1).finish()
    await untilCalls(method, 3)
    expect(nth(method.calls, 2).job.downloadId).toBe(c)
    await nth(method.calls, 2).finish()
    await svc.settled()
    expect(method.discards).toEqual([])
  })

  it('ignores pause on a finished or failed row and resume on a row that is not paused', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    svc.pause(id)
    svc.resume(id)
    expect(state(svc, id)).toBe('done')
    svc.pause(999)
    svc.resume(999)
  })

  it('does not count a fetch that ended after the pause as a failure', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(method, 1)
    svc.pause(id)
    await svc.settled()
    expect(state(svc, id)).toBe('paused')
    expect(row(svc, id)?.failure).toBeNull()
  })
})

describe('failure and Try again', () => {
  it('shows the method’s reason, frees the slot and keeps the next row going', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b] = enqueueMovies(svc, 1, 2)
    svc.start()
    await untilCalls(method, 1)
    nth(method.calls, 0).fail(new MethodFailure('subscriptionEnded', 'ended'))
    await untilCalls(method, 2)
    expect(row(svc, a)).toMatchObject({ state: 'failed', failure: 'subscriptionEnded', stage: null })
    expect(row(svc, a)?.finishedAt).not.toBeNull()
    expect(state(svc, b)).toBe('downloading')
    expect(updates().filter((u) => u.id === a).map((u) => u.state)).toEqual(['waiting', 'downloading', 'failed'])
    await nth(method.calls, 1).finish()
    await svc.settled()
  })

  describe('when the service asks us to try again later', () => {
    const delayMs = 10 * 60_000

    async function refuseFirstRow() {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
      const method = fakeMethod()
      const svc = build({ methods: [method], concurrency: 1 })
      const [a, b] = enqueueMovies(svc, 1, 2)
      svc.start()
      await untilCalls(method, 1)
      nth(method.calls, 0).fail(new MethodFailure('serviceRefused', 'slow down', delayMs))
      // The refused row steps aside; the next one takes the slot.
      await untilCalls(method, 2)
      return { method, svc, a, b }
    }

    it('shows Waiting instead of Failed, lets the next row go, and starts again after the delay', async () => {
      const { method, svc, a, b } = await refuseFirstRow()
      expect(nth(method.calls, 1).job.downloadId).toBe(b)
      expect(row(svc, a)).toMatchObject({ state: 'waiting', failure: null, finishedAt: null })
      await nth(method.calls, 1).finish()

      await vi.advanceTimersByTimeAsync(delayMs - 1)
      expect(method.calls).toHaveLength(2)
      expect(state(svc, a)).toBe('waiting')

      await vi.advanceTimersByTimeAsync(1)
      await untilCalls(method, 3)
      expect(nth(method.calls, 2).job.downloadId).toBe(a)
      expect(state(svc, a)).toBe('downloading')
      await nth(method.calls, 2).finish()
      await svc.settled()
      expect(state(svc, a)).toBe('done')
    })

    it('does not start a paused row when the delay ends, and resuming it goes straight back in the queue', async () => {
      const { method, svc, a } = await refuseFirstRow()
      await nth(method.calls, 1).finish()
      svc.pause(a)
      await vi.advanceTimersByTimeAsync(delayMs)
      expect(method.calls).toHaveLength(2)
      expect(state(svc, a)).toBe('paused')
      svc.resume(a)
      await untilCalls(method, 3)
      expect(nth(method.calls, 2).job.downloadId).toBe(a)
      await nth(method.calls, 2).finish()
      await svc.settled()
    })

    it('drops a cancelled row for good: nothing starts when the delay ends', async () => {
      const { method, svc, a } = await refuseFirstRow()
      await nth(method.calls, 1).finish()
      await svc.cancel(a)
      await vi.advanceTimersByTimeAsync(delayMs)
      expect(method.calls).toHaveLength(2)
      expect(svc.list().map((r) => r.id)).not.toContain(a)
    })
  })

  it.each([
    ['ENOSPC', 'diskFull'],
    ['ENOENT', 'notFoundOnDisk'],
    ['ECONNRESET', 'network'],
    ['EPRIVATEDNS', 'privateDns'],
    ['EWHATEVER', 'unknown']
  ])('maps a %s error to the %s reason', async (code, failure) => {
    const method = fakeMethod()
    method.failWith(Object.assign(new Error('x'), { code }))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    expect(row(svc, id)).toMatchObject({ state: 'failed', failure })
  })

  describe('when the service cannot be reached for a moment', () => {
    it('starts the row again by itself and keeps it downloading: a blip never leaves a failed row', async () => {
      const method = fakeMethod()
      const svc = build({ methods: [method], networkRetryMs: [1, 1] })
      const id = svc.enqueue(movieRequest())
      svc.start()
      await untilCalls(method, 1)
      nth(method.calls, 0).report({ progress: 0, stage: 'connecting', methodState: { remoteId: 'r1' } })
      nth(method.calls, 0).fail(new MethodFailure('privateDns', 'private DNS servers unreachable, cannot look up api.alldebrid.com'))
      await untilCalls(method, 2)
      expect(state(svc, id)).toBe('downloading')
      expect(nth(method.calls, 1).job.methodState).toEqual({ remoteId: 'r1' })
      await nth(method.calls, 1).finish()
      await svc.settled()
      expect(row(svc, id)).toMatchObject({ state: 'done', failure: null })
      expect(updates().filter((u) => u.id === id).map((u) => u.state)).not.toContain('failed')
    })

    it.each([
      ['privateDns', new MethodFailure('privateDns', 'private DNS servers unreachable')],
      ['network', Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' })]
    ])('fails with the %s reason only once every retry is spent', async (failure, error) => {
      const method = fakeMethod()
      method.failWith(error)
      const fetch = vi.spyOn(method, 'fetch')
      const svc = build({ methods: [method], networkRetryMs: [1, 1] })
      const id = svc.enqueue(movieRequest())
      svc.start()
      await svc.settled()
      expect(fetch).toHaveBeenCalledTimes(3)
      expect(row(svc, id)).toMatchObject({ state: 'failed', failure })
    })

    it('does not start a row again for a failure that is not about the network', async () => {
      const method = fakeMethod()
      method.failWith(new MethodFailure('subscriptionEnded', 'ended'))
      const fetch = vi.spyOn(method, 'fetch')
      const svc = build({ methods: [method], networkRetryMs: [1, 1] })
      const id = svc.enqueue(movieRequest())
      svc.start()
      await svc.settled()
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(state(svc, id)).toBe('failed')
    })
  })

  it('retry puts the row at the back of the queue and starts it again, keeping saved method state', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b] = enqueueMovies(svc, 1, 2)
    svc.start()
    await untilCalls(method, 1)
    nth(method.calls, 0).report({ progress: 0.5, stage: 'downloading', methodState: { resume: 'here' } })
    nth(method.calls, 0).fail(new MethodFailure('network', 'down'))
    await untilCalls(method, 2) // b started
    svc.retry(a)
    expect(row(svc, a)).toMatchObject({ state: 'waiting', failure: null, finishedAt: null })
    await nth(method.calls, 1).finish()
    await untilCalls(method, 3)
    expect(nth(method.calls, 2).job).toMatchObject({ downloadId: a, methodState: { resume: 'here' } })
    await nth(method.calls, 2).finish()
    await svc.settled()
    expect([state(svc, a), state(svc, b)]).toEqual(['done', 'done'])
    expect(updates().filter((u) => u.state === 'downloading' && u.stage === 'resolving').map((u) => u.id)).toEqual([a, b, a])
  })

  it('does nothing on retry of a row that did not fail', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.retry(id)
    svc.start()
    await untilCalls(method, 1)
    svc.retry(id)
    expect(method.calls).toHaveLength(1)
    await nth(method.calls, 0).finish()
    await svc.settled()
  })

  it('fails with "not found on disk" when the method reports a file that is not there, and fetches only what is missing on retry', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(seasonRequest(2))
    svc.start()
    await untilCalls(method, 1)
    // The method says it fetched both episodes, then the second one is gone.
    const written = await nth(method.calls, 0).finish()
    await rm(nth(written, 1).path)
    await svc.settled()
    expect(row(svc, id)).toMatchObject({ state: 'failed', failure: 'notFoundOnDisk' })
    expect(db.prepare('SELECT state FROM download_items ORDER BY id').all()).toEqual([{ state: 'done' }, { state: 'failed' }])

    svc.retry(id)
    await untilCalls(method, 2)
    // The first episode is already placed: the retry asks only for the second.
    expect(nth(method.calls, 1).job.items).toHaveLength(1)
    await nth(method.calls, 1).finish()
    await svc.settled()
    expect(row(svc, id)?.state).toBe('done')
    expect(historyRows()).toHaveLength(2)
  })

  it('fails with the method gone when nothing handles the row’s kind, instead of hanging', async () => {
    const id = build({ methods: [fakeMethod('torrent')] }).enqueue(movieRequest())
    // The only method disappears between sessions.
    const other = build({ methods: [fakeMethod('debrid')] })
    other.start()
    await other.settled()
    expect(row(other, id)).toMatchObject({ state: 'failed', failure: 'unknown' })
  })
})

describe('cancel', () => {
  it('stops a running download, discards its data and removes the row and its work folder', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b] = enqueueMovies(svc, 1, 2)
    svc.start()
    await untilCalls(method, 1)
    await mkdir(nth(method.calls, 0).job.workDir, { recursive: true })
    await writeFile(join(nth(method.calls, 0).job.workDir, 'partial'), 'x')

    await svc.cancel(a)

    expect(nth(method.calls, 0).signal.aborted).toBe(true)
    expect(method.discards.map((j) => j.downloadId)).toEqual([a])
    expect(existsSync(nth(method.calls, 0).job.workDir)).toBe(false)
    expect(svc.list().map((r) => r.id)).toEqual([b])
    expect(removedIds()).toEqual([a])
    expect(db.prepare('SELECT COUNT(*) AS n FROM download_items WHERE download_id = ?').get(a)).toEqual({ n: 0 })
    // The slot went on to the next row.
    await untilCalls(method, 2)
    await nth(method.calls, 1).finish()
    await svc.settled()
  })

  it('removes a waiting, paused or failed row (discarding what a failed one left)', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [running, waiting, paused] = enqueueMovies(svc, 1, 2, 3)
    svc.pause(paused)
    svc.start()
    await untilCalls(method, 1)
    await svc.cancel(waiting)
    await svc.cancel(paused)
    expect(svc.list().map((r) => r.id)).toEqual([running])
    nth(method.calls, 0).fail(new MethodFailure('network', 'down'))
    await svc.settled()
    await svc.cancel(running)
    expect(svc.list()).toEqual([])
    expect(method.discards.map((j) => j.downloadId).sort()).toEqual([running, waiting, paused].sort())
    expect(removedIds()).toEqual([waiting, paused, running])
  })

  it('on a finished row only clears it: the files and any seeding stay untouched', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    await svc.cancel(id)
    expect(method.discards).toEqual([])
    expect(svc.list()).toEqual([])
    expect(existsSync(movieDest())).toBe(true)
    expect(historyRows()).toHaveLength(1)
  })

  it('still removes the row when the method cannot discard', async () => {
    const method = fakeMethod()
    method.discard = vi.fn().mockRejectedValue(new Error('helper not running'))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    await svc.cancel(id)
    expect(svc.list()).toEqual([])
    expect(method.discard).toHaveBeenCalledOnce()
  })

  it('answers a second cancel and an unknown id quietly', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(method, 1)
    await Promise.all([svc.cancel(id), svc.cancel(id), svc.cancel(12345)])
    expect(method.discards).toHaveLength(1)
    expect(removedIds()).toEqual([id])
  })
})

describe('clear and revealPathOf', () => {
  async function finishedRows() {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const ids = enqueueMovies(svc, 1, 2, 3)
    svc.start()
    await svc.settled()
    return { svc, ids, method }
  }

  it('clear removes one finished row, never the file, and keeps the Downloaded record', async () => {
    const { svc, ids } = await finishedRows()
    svc.clear(ids[1])
    expect(svc.list().map((r) => r.id)).toEqual([ids[0], ids[2]])
    expect(removedIds()).toEqual([ids[1]])
    expect(existsSync(join(root, 'Movies', 'Dune Part Two (2024)'))).toBe(true)
    expect(historyRows()).toHaveLength(3)
  })

  it('clearFinished removes every finished row and leaves the others', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], concurrency: 1 })
    const [a, b, c] = enqueueMovies(svc, 1, 2, 3)
    method.auto()
    svc.pause(c)
    svc.start()
    await svc.settled()
    method.failWith(new MethodFailure('network', 'x'))
    const d = svc.enqueue(movieRequest(4))
    await svc.settled()
    svc.clearFinished()
    expect(svc.list().map((r) => [r.id, r.state])).toEqual([
      [c, 'paused'],
      [d, 'failed']
    ])
    expect(removedIds().sort()).toEqual([a, b].sort())
  })

  it('does not clear a row that is not finished', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.clear(id)
    expect(svc.list()).toHaveLength(1)
    expect(removedIds()).toEqual([])
  })

  it('revealPathOf refuses a row that is not finished or does not exist', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    await expect(svc.revealPathOf(id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(svc.revealPathOf(777)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('revealPathOf shows the folder once the person moved the file away', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    await rename(movieDest(), join(root, 'elsewhere.mkv'))
    expect(await svc.revealPathOf(id)).toBe(join(root, 'Movies', 'Dune Part Two (2024)'))
  })

  it('revealPathOf refuses a cleared row', async () => {
    const { svc, ids } = await finishedRows()
    svc.clear(ids[0])
    await expect(svc.revealPathOf(ids[0])).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('Downloaded history', () => {
  it('lists the release names of everything downloaded, once each', async () => {
    const method = fakeMethod()
    method.auto()
    const svc = build({ methods: [method], concurrency: 1 })
    expect([...svc.downloadedNames()]).toEqual([])
    svc.enqueue(movieRequest(1))
    svc.enqueue(movieRequest(1))
    svc.enqueue(seasonRequest(1))
    svc.start()
    await svc.settled()
    expect([...svc.downloadedNames()].sort()).toEqual(['Dune.Part.Two.2024.1080p.WEB-DL-NTb', 'The.Bear.S02.1080p.WEB-DL-NTb'])
  })

  it('writes nothing for a download that failed or was cancelled', async () => {
    const method = fakeMethod()
    method.failWith(new MethodFailure('network', 'x'))
    const svc = build({ methods: [method] })
    const failed = svc.enqueue(movieRequest(1))
    svc.start()
    await svc.settled()
    await svc.cancel(failed)
    expect(historyRows()).toEqual([])
  })
})

describe('moves that fail', () => {
  /** A mover that fails the first `times` moves, then behaves. */
  function flakyMover(times: number, code: string): ItemMover & { attempts: number } {
    const real = createFileMover(db)
    const flaky = {
      attempts: 0,
      ...real,
      place: async (source: string, destination: string, keep: boolean, itemId?: number) => {
        flaky.attempts++
        if (flaky.attempts <= times) throw Object.assign(new Error('move failed'), { code })
        return real.place(source, destination, keep, itemId)
      }
    }
    return flaky
  }

  it('fails with "disk full" and on retry moves the already fetched file without fetching again', async () => {
    const method = fakeMethod()
    method.auto()
    const fetch = vi.spyOn(method, 'fetch')
    const svc = build({ methods: [method], mover: flakyMover(1, 'ENOSPC') })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    expect(row(svc, id)).toMatchObject({ state: 'failed', failure: 'diskFull' })
    expect(db.prepare('SELECT state FROM download_items').all()).toEqual([{ state: 'fetched' }])
    expect(historyRows()).toEqual([])

    svc.retry(id)
    await svc.settled()
    expect(fetch).toHaveBeenCalledOnce()
    expect(row(svc, id)?.state).toBe('done')
    expect(existsSync(movieDest())).toBe(true)
    expect(historyRows()).toHaveLength(1)
  })

  it('a source that vanished makes the item fetch again instead of retrying the move forever', async () => {
    const method = fakeMethod()
    method.auto()
    const fetch = vi.spyOn(method, 'fetch')
    const svc = build({ methods: [method], mover: flakyMover(1, 'ENOENT') })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await svc.settled()
    expect(row(svc, id)).toMatchObject({ state: 'failed', failure: 'notFoundOnDisk' })
    expect(db.prepare('SELECT state, source_path FROM download_items').all()).toEqual([{ state: 'failed', source_path: null }])
    svc.retry(id)
    await svc.settled()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(row(svc, id)?.state).toBe('done')
  })

  it('keeps the episodes already placed when a later one fails, and finishes the rest on retry', async () => {
    const method = fakeMethod()
    method.auto()
    const real = createFileMover(db)
    let placed = 0
    const mover: ItemMover = {
      ...real,
      place: async (s, d, k, i) => {
        if (placed++ === 1) throw Object.assign(new Error('full'), { code: 'ENOSPC' })
        return real.place(s, d, k, i)
      }
    }
    const svc = build({ methods: [method], mover })
    const id = svc.enqueue(seasonRequest(3))
    svc.start()
    await svc.settled()
    expect(row(svc, id)?.state).toBe('failed')
    expect(historyRows()).toHaveLength(1)
    svc.retry(id)
    await svc.settled()
    expect(row(svc, id)?.state).toBe('done')
    expect(historyRows()).toHaveLength(3)
    expect(await files(join(root, 'TV', 'The Bear (2022)', 'Season 02'))).toHaveLength(3)
  })
})

describe('after a restart', () => {
  it('resumes every row that was downloading or waiting, in order, with the method’s saved state', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const first = fakeMethod()
    const svc1 = build({ methods: [first], concurrency: 2 })
    const [a, b, c] = enqueueMovies(svc1, 1, 2, 3)
    svc1.start()
    await untilCalls(first, 2)
    first.calls.find((call) => call.job.downloadId === a)?.report({ progress: 0.3, stage: 'downloading', methodState: { at: 'A' } })
    first.calls.find((call) => call.job.downloadId === b)?.report({ progress: 0.6, stage: 'toService', methodState: { at: 'B' } })
    await vi.advanceTimersByTimeAsync(300) // the saved state is flushed
    vi.useRealTimers()
    // The app quits here: svc1 is simply abandoned, as a killed process would be.

    const second = fakeMethod()
    const svc2 = build({ methods: [second], concurrency: 2 })
    svc2.start()
    await untilCalls(second, 2)
    expect(second.calls.map((call) => call.job.downloadId).sort()).toEqual([a, b])
    const stateOf = (id: number) => second.calls.find((call) => call.job.downloadId === id)?.job.methodState
    expect(stateOf(a)).toEqual({ at: 'A' })
    expect(stateOf(b)).toEqual({ at: 'B' })
    expect(svc2.list().map((r) => [r.id, r.state])).toEqual([
      [a, 'downloading'],
      [b, 'downloading'],
      [c, 'waiting']
    ])
    await nth(second.calls, 0).finish()
    await untilCalls(second, 3)
    expect(nth(second.calls, 2).job.downloadId).toBe(c)
    await nth(second.calls, 1).finish()
    await nth(second.calls, 2).finish()
    await svc2.settled()
    expect(svc2.list().map((r) => r.state)).toEqual(['done', 'done', 'done'])
  })

  it('keeps a row the user paused paused, and still resumes the others', async () => {
    const first = fakeMethod()
    const svc1 = build({ methods: [first], concurrency: 1 })
    const [a, b] = enqueueMovies(svc1, 1, 2)
    svc1.start()
    await untilCalls(first, 1)
    svc1.pause(a)
    await untilCalls(first, 2) // b downloading

    const second = fakeMethod()
    second.auto()
    const svc2 = build({ methods: [second], concurrency: 1 })
    svc2.start()
    await svc2.settled()
    expect(second.calls).toHaveLength(0)
    expect(svc2.list().map((r) => [r.id, r.state])).toEqual([
      [a, 'paused'],
      [b, 'done']
    ])
    expect(dbRow(a)).toMatchObject({ user_paused: 1 })
    svc2.resume(a)
    await svc2.settled()
    expect(state(svc2, a)).toBe('done')
  })

  it('does not restart a finished or failed row, and sends no update for them', async () => {
    const first = fakeMethod()
    first.auto()
    const svc1 = build({ methods: [first] })
    svc1.enqueue(movieRequest(1))
    svc1.start()
    await svc1.settled()
    first.failWith(new MethodFailure('network', 'x'))
    const failed = svc1.enqueue(movieRequest(2))
    await svc1.settled()
    emitted.length = 0

    const second = fakeMethod()
    const svc2 = build({ methods: [second] })
    svc2.start()
    await svc2.settled()
    expect(second.calls).toHaveLength(0)
    expect(svc2.list().map((r) => r.state)).toEqual(['done', 'failed'])
    expect(svc2.isQueued(movieTarget(2))).toBe(false)
    expect(state(svc2, failed)).toBe('failed')
  })

  it('does not run twice when start() is called twice', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    svc.enqueue(movieRequest())
    svc.start()
    svc.start()
    await untilCalls(method, 1)
    await settleMacrotasks()
    expect(method.calls).toHaveLength(1)
    await nth(method.calls, 0).finish()
    await svc.settled()
  })

  describe('a move cut short by closing the app', () => {
    /** First session: fetch succeeded, then the app died at the given moment of the move. */
    async function crashDuringMove(atMove: (real: ItemMover, s: string, d: string, k: boolean, i?: number) => Promise<void>) {
      const method = fakeMethod()
      method.auto()
      const real = createFileMover(db)
      const mover: ItemMover = {
        ...real,
        place: async (s, d, k, i) => {
          await atMove(real, s, d, k, i)
          await new Promise<never>(() => {}) // the process is gone: nothing after this runs
        }
      }
      const svc1 = build({ methods: [method], mover })
      const id = svc1.enqueue(movieRequest())
      svc1.start()
      await vi.waitFor(() => expect(db.prepare("SELECT state FROM download_items").get()).toEqual({ state: 'moving' }))
      return id
    }

    const recordMove = (s: string, d: string, k: boolean, i?: number) =>
      db.prepare("INSERT INTO pending_moves (download_item_id, source_path, dest_path, mode, created_at) VALUES (?, ?, ?, ?, 'x')").run(i ?? null, s, d, k ? 'copy' : 'move')

    it('finishes the move on the next start, before anything else, and completes the row', async () => {
      const id = await crashDuringMove(async (_real, s, d, k, i) => void recordMove(s, d, k, i))
      expect(existsSync(movieDest())).toBe(false)
      expect(db.prepare('SELECT COUNT(*) AS n FROM pending_moves').get()).toEqual({ n: 1 })

      const svc2 = build({ methods: [fakeMethod()] })
      svc2.start()
      await svc2.settled()

      expect(await readFile(movieDest(), 'utf8')).toMatch(/^data-/)
      expect(row(svc2, id)).toMatchObject({ state: 'done', progress: 1, destPath: join(root, 'Movies', 'Dune Part Two (2024)') })
      expect(db.prepare('SELECT COUNT(*) AS n FROM pending_moves').get()).toEqual({ n: 0 })
      expect(historyRows()).toHaveLength(1)
      expect(existsSync(join(root, 'userData', 'staging', String(id)))).toBe(false)
    })

    it('does not fetch again and does not record the file twice when the move had already finished', async () => {
      const id = await crashDuringMove((real, s, d, k, i) => real.place(s, d, k, i)) // moved, then died before bookkeeping
      expect(existsSync(movieDest())).toBe(true)
      expect(db.prepare('SELECT state FROM download_items').get()).toEqual({ state: 'moving' })

      const second = fakeMethod()
      const svc2 = build({ methods: [second] })
      svc2.start()
      await svc2.settled()

      expect(second.calls).toHaveLength(0)
      expect(row(svc2, id)?.state).toBe('done')
      expect(historyRows()).toHaveLength(1)
    })

    it('moves a fetched file whose move had not begun', async () => {
      const id = await crashDuringMove(async () => {}) // died before even writing the record
      expect(existsSync(movieDest())).toBe(false)

      const second = fakeMethod()
      const svc2 = build({ methods: [second] })
      svc2.start()
      await svc2.settled()

      expect(second.calls).toHaveLength(0)
      expect(await readFile(movieDest(), 'utf8')).toMatch(/^data-/)
      expect(row(svc2, id)?.state).toBe('done')
    })

    it('finishes the move even of a row the user had paused, without fetching anything more', async () => {
      const id = await crashDuringMove(async (_real, s, d, k, i) => void recordMove(s, d, k, i))
      db.prepare("UPDATE downloads SET state = 'paused', user_paused = 1 WHERE id = ?").run(id)

      const second = fakeMethod()
      const svc2 = build({ methods: [second] })
      svc2.start()
      await svc2.settled()

      expect(existsSync(movieDest())).toBe(true)
      expect(second.calls).toHaveLength(0)
      expect(state(svc2, id)).toBe('done')
    })

    it('leaves a paused row paused when only some of its files were fetched', async () => {
      const method = fakeMethod()
      const svc1 = build({ methods: [method] })
      const id = svc1.enqueue(seasonRequest(2))
      svc1.start()
      await untilCalls(method, 1)
      // Simulate: item 1 fetched and placement under way, item 2 not fetched yet; app quit; user had paused.
      const first = nth(await writeItems(nth(method.calls, 0).job, nth(method.calls, 0).job.workDir), 0)
      const items = db.prepare('SELECT id FROM download_items ORDER BY id').all() as { id: number }[]
      db.prepare("UPDATE download_items SET state = 'moving', source_path = ?, dest_path = ? WHERE id = ?").run(
        first.path,
        join(root, 'TV', 'The Bear (2022)', 'Season 02', 'one.mkv'),
        nth(items, 0).id
      )
      db.prepare("UPDATE download_items SET state = 'fetching' WHERE id = ?").run(nth(items, 1).id)
      db.prepare("UPDATE downloads SET state = 'paused', user_paused = 1 WHERE id = ?").run(id)

      const second = fakeMethod()
      const svc2 = build({ methods: [second] })
      svc2.start()
      await svc2.settled()

      expect(second.calls).toHaveLength(0)
      expect(state(svc2, id)).toBe('paused')
      expect(await readFile(join(root, 'TV', 'The Bear (2022)', 'Season 02', 'one.mkv'), 'utf8')).toMatch(/^data-/)
      expect(db.prepare('SELECT state FROM download_items ORDER BY id').all()).toEqual([{ state: 'done' }, { state: 'pending' }])
      svc2.resume(id)
      await untilCalls(second, 1)
      expect(nth(second.calls, 0).job.items).toHaveLength(1) // only the missing episode
      await nth(second.calls, 0).finish()
      await svc2.settled()
      expect(state(svc2, id)).toBe('done')
    })
  })
})

describe('artwork', () => {
  it('keeps the poster it was queued with, and gives a row queued without one none', () => {
    const svc = build({ methods: [fakeMethod()] })
    const withArt = svc.enqueue({ ...movieRequest(1), artwork: 'babi-img://tmdb/w342/dune.jpg' })
    const without = svc.enqueue(movieRequest(2))
    expect(row(svc, withArt)?.artwork).toBe('babi-img://tmdb/w342/dune.jpg')
    expect(row(svc, without)?.artwork).toBeNull()
    expect(nth(updates(), 0).artwork).toBe('babi-img://tmdb/w342/dune.jpg')
  })

  it('loads a row saved before artwork existed, with no picture', () => {
    const old = openDatabase(':memory:')
    migrate(old, loadMigrations().filter((m) => m.version !== 802))
    old
      .prepare(
        `INSERT INTO downloads (title, media, target, method, release, state, position, created_at, updated_at)
         VALUES ('Dune: Part Two (2024)', 'movie', '{"kind":"movie","tmdbId":1}', 'torrent', NULL, 'done', 1, '2026-10-01', '2026-10-01')`
      )
      .run()
    expect(migrate(old).applied).toEqual([802])
    const svc = build({ db: old })
    expect(svc.list()).toMatchObject([{ title: 'Dune: Part Two (2024)', state: 'done', artwork: null }])
  })
})

describe('books', () => {
  const visitorLimit = (retryAfterMs = 3_600_000) => new DailyLimit(false, retryAfterMs)
  const accountLimit = (retryAfterMs = 3_600_000) => new DailyLimit(true, retryAfterMs)
  const released = (call: Call) => (call.job.release.source === 'zlibrary' ? call.job.release.id : call.job.release.source)
  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  /** A Z-Library row stopped on the login question. */
  async function askedRow(request: EnqueueRequest, options: Build = {}) {
    const zlibrary = fakeMethod('zlibrary')
    const torrent = fakeMethod()
    const svc = build({ methods: [zlibrary, torrent], ...options })
    const id = svc.enqueue(request)
    svc.start()
    await untilCalls(zlibrary, 1)
    nth(zlibrary.calls, 0).fail(visitorLimit())
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'paused', loginAsked: true }))
    return { svc, zlibrary, torrent, id }
  }

  describe('read aloud', () => {
    const target: GrabTarget = { kind: 'book', bookId: 'ol:OL893415W', audio: true }
    const audiobook = (fallbacks: ChosenRelease[] = []): EnqueueRequest =>
      bookRequest(fallbacks, { target, method: 'torrent', release: bookTorrent, items: bookRequest().items.map((item) => ({ ...item, audio: true })) })
    const placed = async () => (await files(join(root, 'Books'))).filter((path) => /\.\w+$/.test(path)).sort()
    const partsOf = (id: number) =>
      db
        .prepare('SELECT state, naming FROM download_items WHERE download_id = ? ORDER BY id')
        .all(id)
        .map(({ state, naming }) => {
          const { part, parts } = JSON.parse(String(naming)) as { part?: number; parts?: number }
          return { state, part, parts }
        })
    /** Moves files, except the attempts listed (from 1), whose file is gone. */
    const losing = (...lost: number[]): ItemMover => {
      const real = createFileMover(db)
      let attempt = 0
      return {
        ...real,
        place: async (...args) => {
          if (lost.includes(++attempt)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
          return real.place(...args)
        }
      }
    }

    it('numbers its files in listening order in a folder of their own', async () => {
      const torrent = fakeMethod()
      const svc = build({ methods: [torrent] })
      const id = svc.enqueue(audiobook())
      svc.start()
      await untilCalls(torrent, 1)
      await nth(torrent.calls, 0).finishAudio(['b-first.mp3', 'a-second.mp3'])
      await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
      expect(await placed()).toEqual(['Frank Herbert/Dune (1965)/Dune (1965) - 01.mp3', 'Frank Herbert/Dune (1965)/Dune (1965) - 02.mp3'])
      expect(await readFile(join(root, 'Books', 'Frank Herbert', 'Dune (1965)', 'Dune (1965) - 01.mp3'), 'utf8')).toBe('b-first.mp3')
      expect(historyRows()).toMatchObject([{ book_id: 'ol:OL893415W', audio: 1 }, { book_id: 'ol:OL893415W', audio: 1 }])
    })

    it('files a single file like any book', async () => {
      const torrent = fakeMethod()
      const svc = build({ methods: [torrent] })
      const id = svc.enqueue(audiobook())
      svc.start()
      await untilCalls(torrent, 1)
      await nth(torrent.calls, 0).finishAudio(['dune.m4b'])
      await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
      expect(await placed()).toEqual(['Frank Herbert/Dune (1965).m4b'])
    })

    it('gets again only the part that vanished, under its own number', async () => {
      const torrent = fakeMethod()
      const svc = build({ methods: [torrent], mover: losing(2) })
      const id = svc.enqueue(audiobook())
      svc.start()
      await untilCalls(torrent, 1)
      await nth(torrent.calls, 0).finishAudio(['1.mp3', '2.mp3'])
      await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'failed', failure: 'notFoundOnDisk' }))
      svc.retry(id)
      await untilCalls(torrent, 2)
      expect(nth(torrent.calls, 1).job.items.map((item) => item.book?.part)).toEqual([2])
      await nth(torrent.calls, 1).finishAudio(['1.mp3', '2.mp3'])
      await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
      expect(await placed()).toEqual(['Frank Herbert/Dune (1965)/Dune (1965) - 01.mp3', 'Frank Herbert/Dune (1965)/Dune (1965) - 02.mp3'])
      expect(await readFile(join(root, 'Books', 'Frank Herbert', 'Dune (1965)', 'Dune (1965) - 02.mp3'), 'utf8')).toBe('2.mp3')
    })

    it('forgets the parts of a copy it leaves: the next one is cut differently', async () => {
      const torrent = fakeMethod()
      const svc = build({ methods: [torrent], mover: losing(1, 2) })
      const id = svc.enqueue(audiobook([{ ...bookTorrent, rawName: 'Dune, another reading', magnet: 'magnet:?xt=urn:btih:b01' }]))
      svc.start()
      await untilCalls(torrent, 1)
      await nth(torrent.calls, 0).finishAudio(['1.mp3', '2.mp3'])
      await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
      svc.retry(id)
      await vi.waitFor(() => expect(partsOf(id)).toEqual([{ state: 'pending', part: 1, parts: 2 }, { state: 'failed', part: 2, parts: 2 }]))
      await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
      svc.retry(id)
      await untilCalls(torrent, 2)
      nth(torrent.calls, 1).fail(new MethodFailure('noSource', 'no one is sharing it'))
      await untilCalls(torrent, 3)
      expect(partsOf(id)).toEqual([{ state: 'fetching', part: undefined, parts: undefined }])
      await nth(torrent.calls, 2).finishAudio(['whole.m4b'])
      await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
      expect(await placed()).toEqual(['Frank Herbert/Dune (1965).m4b'])
    })
  })

  it('files volumes under their series and tells the method which volume it wants', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const svc = build({ methods: [zlibrary], concurrency: 1 })
    svc.enqueue(volumeRequest(3, ''))
    svc.enqueue(volumeRequest(4, 'Golden Age'))
    svc.start()
    await untilCalls(zlibrary, 1)
    expect(nth(nth(zlibrary.calls, 0).job.items, 0).book).toEqual({ kind: 'manga', volume: 3, titles: ['Berserk'], authors: ['Kentaro Miura'] })
    await nth(zlibrary.calls, 0).finish()
    await untilCalls(zlibrary, 2)
    await nth(zlibrary.calls, 1).finish()
    await svc.settled()
    expect((await files(join(root, 'Books'))).sort()).toEqual(['Berserk', 'Berserk/Berserk - Vol. 03.epub', 'Berserk/Berserk - Vol. 04 - Golden Age.epub'])
    expect(historyRows()).toMatchObject([
      { item_kind: 'book', book_id: 'al:30002', volume: 3, method: 'zlibrary', release_name: null },
      { item_kind: 'book', book_id: 'al:30002', volume: 4 }
    ])
  })

  it('leaves a Z-Library copy that fails, for the next one and then a torrent, which ends in the books folder', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const torrent = fakeMethod()
    const svc = build({ methods: [zlibrary, torrent] })
    const id = svc.enqueue(bookRequest([zlibraryCopy('2'), bookTorrent]))
    svc.start()
    await untilCalls(zlibrary, 1)
    nth(zlibrary.calls, 0).fail(new MethodFailure('unknown', 'not a book file'))
    await untilCalls(zlibrary, 2)
    expect(released(nth(zlibrary.calls, 1))).toBe('2')
    nth(zlibrary.calls, 1).fail(new MethodFailure('noSource', 'gone'))
    await untilCalls(torrent, 1)
    await nth(torrent.calls, 0).finish()
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
    expect(await files(join(root, 'Books'))).toContain('Frank Herbert/Dune (1965).epub')
    expect(historyRows()).toMatchObject([{ item_kind: 'book', book_id: 'ol:OL893415W', volume: null, method: 'torrent', release_name: 'Frank Herbert - Dune (epub)' }])
  })

  it('goes to the torrent, not to another Z-Library copy, when the site stays out of reach', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const torrent = fakeMethod()
    const svc = build({ methods: [zlibrary, torrent], networkRetryMs: [1] })
    svc.enqueue(bookRequest([zlibraryCopy('2'), bookTorrent]))
    svc.start()
    await untilCalls(zlibrary, 1)
    nth(zlibrary.calls, 0).fail(new MethodFailure('network', 'down'))
    await untilCalls(zlibrary, 2)
    expect(released(nth(zlibrary.calls, 1))).toBe('1')
    nth(zlibrary.calls, 1).fail(new MethodFailure('network', 'down'))
    await untilCalls(torrent, 1)
    expect(zlibrary.calls).toHaveLength(2)
  })

  it('does not burn through the copies when the disk is full', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const svc = build({ methods: [zlibrary] })
    const id = svc.enqueue(bookRequest([zlibraryCopy('2')]))
    svc.start()
    await untilCalls(zlibrary, 1)
    nth(zlibrary.calls, 0).fail(new MethodFailure('diskFull', 'no space'))
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'failed', failure: 'diskFull' }))
    expect(zlibrary.calls).toHaveLength(1)
  })

  it('asks for a login at the daily limit; the question survives a restart, Resume does not skip it, and logging in goes on with the same copy', async () => {
    const { id } = await askedRow(bookRequest([bookTorrent]))
    const zlibrary = fakeMethod('zlibrary')
    const torrent = fakeMethod()
    const svc = build({ methods: [zlibrary, torrent] })
    svc.start()
    await svc.settled()
    svc.resume(id)
    await settleMacrotasks()
    expect(row(svc, id)).toMatchObject({ state: 'paused', loginAsked: true })
    svc.answerLogin('loggedIn')
    await untilCalls(zlibrary, 1)
    expect(released(nth(zlibrary.calls, 0))).toBe('1')
    expect(row(svc, id)).toMatchObject({ state: 'downloading', loginAsked: false })
    // Over the limit again on this very copy: it was asked once, so it goes on elsewhere.
    nth(zlibrary.calls, 0).fail(visitorLimit())
    await untilCalls(torrent, 1)
  })

  it('can be cancelled while it asks', async () => {
    const { svc, id } = await askedRow(bookRequest())
    await svc.cancel(id)
    expect(row(svc, id)).toBeUndefined()
    svc.answerLogin('loggedIn')
    expect(row(svc, id)).toBeUndefined()
  })

  it('"Not now" takes the torrent, skipping Z-Library copies under the same limit, and comes back to them last', async () => {
    const { svc, zlibrary, torrent, id } = await askedRow(bookRequest([zlibraryCopy('2'), bookTorrent]))
    svc.answerLogin('notNow')
    await untilCalls(torrent, 1)
    expect(askZlibraryLogin).toBe(true)
    expect(zlibrary.calls).toHaveLength(1)
    nth(torrent.calls, 0).fail(new MethodFailure('noSource', 'no one is sharing it'))
    await untilCalls(zlibrary, 2)
    expect(released(nth(zlibrary.calls, 1))).toBe('1')
    nth(zlibrary.calls, 1).fail(visitorLimit())
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'waiting', stage: 'busyLater', loginAsked: false }))
  })

  it('waits for the limit to end when there is no other copy, then tries again by itself', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const svc = build({ methods: [zlibrary] })
    const id = svc.enqueue(bookRequest())
    svc.start()
    await untilCalls(zlibrary, 1)
    nth(zlibrary.calls, 0).fail(visitorLimit(300))
    await vi.waitFor(() => expect(row(svc, id)?.loginAsked).toBe(true))
    svc.answerLogin('notNow')
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'waiting', stage: 'busyLater', loginAsked: false }))
    await untilCalls(zlibrary, 2)
    await nth(zlibrary.calls, 1).finish()
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
  })

  it('"Don’t ask again" answers every asking row, one about to hit the limit included, and later downloads never ask', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const svc = build({ methods: [zlibrary], concurrency: 3 })
    const ids = [1, 2, 3].map((volume) => svc.enqueue(volumeRequest(volume, '')))
    svc.start()
    await untilCalls(zlibrary, 3)
    nth(zlibrary.calls, 0).fail(visitorLimit())
    nth(zlibrary.calls, 1).fail(visitorLimit())
    await vi.waitFor(() => expect(svc.list().filter((r) => r.loginAsked)).toHaveLength(2))
    svc.answerLogin('never')
    nth(zlibrary.calls, 2).fail(visitorLimit())
    const later = svc.enqueue(volumeRequest(4, ''))
    await untilCalls(zlibrary, 4)
    nth(zlibrary.calls, 3).fail(visitorLimit())
    for (const id of [...ids, later]) await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'waiting', stage: 'busyLater', loginAsked: false }))
    expect(askZlibraryLogin).toBe(false)
    // Logging in from Settings later ends the wait for all of them.
    svc.answerLogin('loggedIn')
    await untilCalls(zlibrary, 7)
  })

  it('does not ask someone already logged in: the next copy is taken', async () => {
    const zlibrary = fakeMethod('zlibrary')
    const torrent = fakeMethod()
    const svc = build({ methods: [zlibrary, torrent] })
    svc.enqueue(bookRequest([bookTorrent]))
    svc.start()
    await untilCalls(zlibrary, 1)
    nth(zlibrary.calls, 0).fail(accountLimit())
    await untilCalls(torrent, 1)
    expect(updates().some((r) => r.loginAsked)).toBe(false)
  })

  it('never starts a direct torrent nobody agreed to without a VPN, after a retry or a restart either, and keeps it for when one is on', async () => {
    let warns = true
    const { svc, torrent, id } = await askedRow(bookRequest([bookTorrent]), { vpnWarns: async () => warns })
    svc.answerLogin('notNow')
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'failed', failure: 'fallbackNeedsVpn' }))
    svc.retry(id)
    await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))

    const zlibrary = fakeMethod('zlibrary')
    const after = build({ methods: [zlibrary, torrent], vpnWarns: async () => warns })
    after.start()
    after.retry(id)
    await vi.waitFor(() => expect(row(after, id)).toMatchObject({ state: 'failed', failure: 'fallbackNeedsVpn' }))
    expect(torrent.calls).toHaveLength(0)
    warns = false
    after.retry(id)
    await untilCalls(torrent, 1)
    expect(row(after, id)).toMatchObject({ state: 'downloading', failure: null })
    expect(zlibrary.calls).toHaveLength(0)
  })
})

describe("Auto's next copies", () => {
  const copy = (rawName: string, site: string) => ({
    source: 'torrent' as const,
    rawName,
    site,
    magnet: `magnet:?xt=urn:btih:${rawName.length}`,
    torrentUrl: null,
    infohash: null,
    private: false,
    sizeBytes: 1_000_000
  })

  // Reported in 0.1.5: one dead copy failed the whole Auto download although the search had found others.
  it('moves to the next copy when the chosen one has no source, and the row ends done', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const method = fakeMethod()
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest(693134, { fallbacks: [copy('Dune.Part.Two.2024.1080p.B', 'YTS'), copy('Dune.Part.Two.2024.1080p.C', 'EZTV')] }))
    svc.start()
    await untilCalls(method, 1)
    nth(method.calls, 0).report({ progress: 0, stage: 'connecting', methodState: { remoteId: 'old' } })
    nth(method.calls, 0).fail(new MethodFailure('noSource', 'Nothing started on the service: no one is sharing this torrent'))
    await untilCalls(method, 2)
    const second = nth(method.calls, 1).job
    expect(second.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.B', site: 'YTS' })
    expect(second.methodState).toBeNull()
    expect(second.items.map((i) => i.fileIndex)).toEqual([null])
    expect(method.discards.map((j) => j.release)).toMatchObject([{ rawName: 'Dune.Part.Two.2024.1080p.WEB-DL-NTb' }])
    expect(dbRow(id)).toMatchObject({ fallbacks: JSON.stringify([copy('Dune.Part.Two.2024.1080p.C', 'EZTV')]) })
    expect(warn).toHaveBeenCalledWith(expect.stringMatching(/^\[downloads\] #\d+ "Dune\.Part\.Two\.2024\.1080p\.WEB-DL-NTb" from 1337x has no source \(Nothing started.*\); trying the next copy, "Dune\.Part\.Two\.2024\.1080p\.B" from YTS$/))
    await nth(method.calls, 1).finish()
    await svc.settled()
    expect(state(svc, id)).toBe('done')
    expect(updates().some((u) => u.id === id && u.state === 'failed')).toBe(false)
  })

  it('fails with the last reason once every copy had no source', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const method = fakeMethod()
    method.failWith(new MethodFailure('noSource', 'none'))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest(693134, { fallbacks: [copy('Dune.B', 'YTS')] }))
    svc.start()
    await svc.settled()
    await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
    expect(row(svc, id)?.failure).toBe('noSource')
    expect(dbRow(id)).toMatchObject({ fallbacks: null, release: JSON.stringify(copy('Dune.B', 'YTS')) })
  })

  it('never swaps copies for another kind of failure', async () => {
    const method = fakeMethod()
    method.failWith(new MethodFailure('diskFull', 'full'))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest(693134, { fallbacks: [copy('Dune.B', 'YTS')] }))
    svc.start()
    await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
    expect(row(svc, id)?.failure).toBe('diskFull')
    expect(dbRow(id)).toMatchObject({ release: expect.stringContaining('"rawName":"Dune.Part.Two.2024.1080p.WEB-DL-NTb"') })
  })
})

// Reported 2026-10-27: "any issue on youtube should fallback to torrents, not fail".
describe('when YouTube Music fails', () => {
  const copyA = {
    source: 'torrent' as const,
    rawName: 'Rihanna - ANTI (2016) [MP3 320]',
    site: 'TPB',
    magnet: 'magnet:?xt=urn:btih:anti-a',
    torrentUrl: null,
    infohash: null,
    private: false,
    sizeBytes: 120_000_000
  }
  const copyB = { ...copyA, rawName: 'Rihanna - ANTI (Deluxe) 320kbps', site: 'Knaben', magnet: 'magnet:?xt=urn:btih:anti-b' }
  // What babidiboo 0.1.7 hit on "Rihanna — ANTI" (one track is age-restricted on YouTube).
  const ageGate = new MethodFailure(
    'serviceRefused',
    'ERROR: [youtube] wfN4PVaOU5Q: Sign in to confirm your age. This video may be inappropriate for some users. Use --cookies-from-browser or --cookies for the authentication.'
  )
  const found = (fallbacks: (typeof copyA)[] = []): MusicFallbackAnswer => ({ found: true, method: 'torrent', release: copyA, fallbacks })

  const anti = (): EnqueueRequest => ({
    ...albumRequest(),
    title: 'Rihanna — ANTI',
    items: [1, 2, 3].map((n) => ({
      kind: 'song' as const,
      title: `Track ${n}`,
      fileIndex: null,
      recordingId: `rec-${n}`,
      albumId: 'alb-1',
      artist: 'Rihanna',
      album: 'ANTI',
      year: 2016,
      trackNumber: n
    }))
  })

  /** Like music-fetch: names the songs that arrived complete, from the state its fetch reported. */
  function youtube(): FakeMethod {
    const method = fakeMethod('ytmusic')
    method.finished = async (job) => {
      const saved = job.methodState
      const done: Record<string, string> = saved && typeof saved === 'object' && 'done' in saved && saved.done && typeof saved.done === 'object' ? { ...saved.done } : {}
      return job.items.flatMap((item) => {
        const path = done[String(item.itemId)]
        return path && existsSync(path) ? [{ itemId: item.itemId, path }] : []
      })
    }
    return method
  }

  /** The first YouTube Music run delivers its first `kept` songs, then fails with `error`. */
  async function failAfter(method: FakeMethod, kept: number, error: unknown) {
    await untilCalls(method, 1)
    const call = nth(method.calls, 0)
    await mkdir(call.job.workDir, { recursive: true })
    const done: Record<string, string> = {}
    for (const item of call.job.items.slice(0, kept)) {
      const path = join(call.job.workDir, `${item.itemId}.m4a`)
      await writeFile(path, 'from youtube')
      done[String(item.itemId)] = path
    }
    call.report({ progress: kept / call.job.items.length, stage: 'downloading', methodState: { done } })
    call.fail(error)
  }

  const itemStates = (id: number) => db.prepare('SELECT title, state FROM download_items WHERE download_id = ? ORDER BY id').all(id)
  const historyMethods = () => db.prepare('SELECT method FROM history ORDER BY id').all().map((r) => r.method)
  const songTitles = (job: DownloadJob) => job.items.map((i) => i.title)

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it('keeps the songs that arrived before an age check and gets only the rest from a torrent, in the same row', async () => {
    const yt = youtube()
    const torrent = fakeMethod('torrent')
    const musicFallback = vi.fn<MusicFallback>(async () => found())
    const svc = build({ methods: [yt, torrent], musicFallback })
    const id = svc.enqueue(anti())
    svc.start()
    await failAfter(yt, 1, ageGate)
    await untilCalls(torrent, 1)

    expect(musicFallback).toHaveBeenCalledWith({ title: 'Rihanna — ANTI', target: { kind: 'album', albumId: 'alb-1' }, recordingIds: ['rec-2', 'rec-3'] })
    const job = nth(torrent.calls, 0).job
    expect(job.release).toEqual(copyA)
    expect(songTitles(job)).toEqual(['Track 2', 'Track 3'])
    expect(job.methodState).toBeNull()
    expect(yt.discards).toHaveLength(1)
    await nth(torrent.calls, 0).finish()
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))

    expect(row(svc, id)?.failure).toBeNull()
    expect((await files(join(root, 'Music', 'Rihanna', 'ANTI'))).sort()).toEqual(['01 Track 1.m4a', '02 Track 2.mp3', '03 Track 3.mp3'])
    expect(historyMethods()).toEqual(['ytmusic', 'torrent', 'torrent'])
    expect(updates().some((u) => u.id === id && u.state === 'failed')).toBe(false)
    expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[downloads\] #\d+ YouTube Music failed \(.*Sign in to confirm your age.*\); kept 1 of 3; getting the rest from "Rihanna - ANTI \(2016\) \[MP3 320\]" from TPB via torrent$/))
  })

  it('falls back for the whole album on any other yt-dlp error', async () => {
    const yt = youtube()
    yt.failWith(new MethodFailure('unknown', 'ERROR: [youtube] Zx9uF0bKqKo: Some new yt-dlp error nobody has seen yet'))
    const torrent = fakeMethod('torrent')
    torrent.auto()
    const musicFallback = vi.fn<MusicFallback>(async () => found())
    const svc = build({ methods: [yt, torrent], musicFallback })
    const id = svc.enqueue(anti())
    svc.start()
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))

    expect(musicFallback).toHaveBeenCalledWith(expect.objectContaining({ recordingIds: ['rec-1', 'rec-2', 'rec-3'] }))
    expect(historyMethods()).toEqual(['torrent', 'torrent', 'torrent'])
  })

  it('moves on to the next torrent copy when the first has no source, still keeping the YouTube songs', async () => {
    const yt = youtube()
    const torrent = fakeMethod('torrent')
    const svc = build({ methods: [yt, torrent], musicFallback: async () => found([copyB]) })
    const id = svc.enqueue(anti())
    svc.start()
    await failAfter(yt, 2, ageGate)
    await untilCalls(torrent, 1)
    nth(torrent.calls, 0).fail(new MethodFailure('noSource', 'no one is sharing this torrent'))
    await untilCalls(torrent, 2)
    const job = nth(torrent.calls, 1).job
    expect(job.release).toEqual(copyB)
    expect(songTitles(job)).toEqual(['Track 3'])
    await nth(torrent.calls, 1).finish()
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
  })

  it('fails in plain words when no other copy exists, keeps what arrived, and Try again fetches only the rest', async () => {
    const yt = youtube()
    const svc = build({ methods: [yt], musicFallback: async () => ({ found: false, reason: 'noCopy' }) })
    const id = svc.enqueue(anti())
    svc.start()
    await failAfter(yt, 1, ageGate)
    await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
    expect(row(svc, id)?.failure).toBe('noOtherCopy')
    expect(nth(itemStates(id), 0)).toEqual({ title: 'Track 1', state: 'done' })
    expect(await files(join(root, 'Music', 'Rihanna', 'ANTI'))).toEqual(['01 Track 1.m4a'])

    svc.retry(id)
    await untilCalls(yt, 2)
    expect(songTitles(nth(yt.calls, 1).job)).toEqual(['Track 2', 'Track 3'])
    await nth(yt.calls, 1).finish()
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
  })

  it('never starts a direct torrent with no VPN on: asks for one instead', async () => {
    const yt = youtube()
    yt.failWith(ageGate)
    const svc = build({ methods: [yt], musicFallback: async () => ({ found: false, reason: 'needsVpn' }) })
    const id = svc.enqueue(anti())
    svc.start()
    await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
    expect(row(svc, id)?.failure).toBe('fallbackNeedsVpn')
  })

  it('still waits, not falls back, when MusicBrainz is busy (not a YouTube problem)', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    const yt = youtube()
    yt.failWith(new MethodFailure('serviceRefused', 'Reading the album: musicbrainz.org is busy', 2 * 60_000))
    const musicFallback = vi.fn<MusicFallback>(async () => found())
    const svc = build({ methods: [yt], musicFallback })
    const id = svc.enqueue(anti())
    svc.start()
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'waiting', failure: null }))
    expect(musicFallback).not.toHaveBeenCalled()
  })
})

describe('copies with broken timestamps', () => {
  const copy = (rawName: string, site: string) => ({
    source: 'torrent' as const,
    rawName,
    site,
    magnet: `magnet:?xt=urn:btih:${rawName.length}`,
    torrentUrl: null,
    infohash: null,
    private: false,
    sizeBytes: 1_000_000
  })
  const fallbacks = [copy('Dune.Part.Two.2024.1080p.B', 'YTS'), copy('Dune.Part.Two.2024.1080p.C', 'EZTV')]

  /**
   * ffmpeg reading files whose content says what they are: "broken" ones give a first minute where most packets share
   * a timestamp, others evenly spaced ones; a re-encode writes "fixed" (or fails with `failFix`).
   */
  function ffmpeg(calls: string[][], { failFix = false } = {}): RunProcess {
    return async ({ args, onStdoutLine, onStderrLine }) => {
      calls.push(args)
      const input = args[args.indexOf('-i') + 1]!
      if (args.includes('framecrc')) {
        const broken = (await readFile(input, 'utf8')).includes('broken')
        onStdoutLine?.('#tb 0: 1/1000')
        for (let n = 0; n < 100; n++) onStdoutLine?.(`0, ${n}, ${broken ? Math.floor(n / 4) * 160 : n * 40}, 40, 100, 0x0`)
        return 0
      }
      if (args.includes('-progress')) {
        if (failFix) return 1
        await writeFile(args.at(-1)!, 'fixed')
        onStdoutLine?.('out_time_us=3000000')
        return 0
      }
      for (const line of ['  Duration: 00:00:06.02, start: 0.000000, bitrate: 900 kb/s', '  Stream #0:0: Video: h264 (High), yuv420p, 1920x1080, 24 fps, 24 tbr', '  Stream #0:1(eng): Audio: aac, 48000 Hz, stereo'])
        onStderrLine?.(line)
      return 1
    }
  }
  const framecrcs = (calls: string[][]) => calls.filter((a) => a.includes('framecrc')).length

  /** The method's peek: the copy's head arrives and is checked; a throw ends the fetch as it would in a method. */
  async function peek(call: Call, content: string): Promise<void> {
    await mkdir(call.job.workDir, { recursive: true })
    const head = join(call.job.workDir, 'head.mkv')
    await writeFile(head, content)
    try {
      await call.job.checkHead!(head, call.signal)
    } catch (error) {
      call.fail(error)
    }
  }

  beforeEach(() => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  it("drops Auto's copy whose head is broken and takes the next one, which is checked afresh", async () => {
    const calls: string[][] = []
    const method = fakeMethod()
    const svc = build({ methods: [method], ffmpeg: ffmpeg(calls) })
    const id = svc.enqueue(movieRequest(693134, { fallbacks }))
    svc.start()
    await untilCalls(method, 1)
    await peek(nth(method.calls, 0), 'broken')
    await untilCalls(method, 2)
    expect(nth(method.calls, 1).job.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.B', site: 'YTS' })
    expect(method.discards).toHaveLength(1)
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringMatching(
        /^\[downloads\] #\d+ "Dune\.Part\.Two\.2024\.1080p\.WEB-DL-NTb" from 1337x has broken video timestamps \(\d+ of \d+ gaps collapsed\); trying the next copy, "Dune\.Part\.Two\.2024\.1080p\.B" from YTS$/
      )
    )
    await peek(nth(method.calls, 1), 'good')
    await nth(method.calls, 1).finish()
    await svc.settled()
    expect(state(svc, id)).toBe('done')
    expect(calls.some((a) => a.includes('-progress'))).toBe(false)
  })

  it('downloads the last copy left anyway and fixes its picture once placed', async () => {
    const calls: string[][] = []
    const method = fakeMethod()
    const svc = build({ methods: [method], ffmpeg: ffmpeg(calls) })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(method, 1)
    await peek(nth(method.calls, 0), 'broken')
    await nth(method.calls, 0).finish(undefined, 'broken')
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
    expect(await readFile(movieDest(), 'utf8')).toBe('fixed')
    const fixing = updates().filter((u) => u.id === id && u.stage === 'fixing')
    expect(fixing.length).toBeGreaterThan(0)
    expect(fixing.every((u) => u.state === 'downloading' && u.progress >= 0.9 && u.progress <= 1)).toBe(true)
    expect(row(svc, id)).toMatchObject({ pictureFix: null, brokenCopy: false })
    // The head, the placed file, and the fixed copy before it replaced the file.
    expect(framecrcs(calls)).toBe(3)
    expect(await files(join(root, 'Movies'))).not.toContainEqual(expect.stringContaining('babidiboo-tmp'))
  })

  it('leaves a file it cannot fix as it was and says so, and the row still completes', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], ffmpeg: ffmpeg([], { failFix: true }) })
    const id = svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(method, 1)
    await nth(method.calls, 0).finish(undefined, 'broken')
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
    expect(row(svc, id)?.pictureFix).toBe('failed')
    expect(await readFile(movieDest(), 'utf8')).toBe('broken')
  })

  it('asks about a hand-picked broken copy, paused, and nothing but an answer moves it on', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], ffmpeg: ffmpeg([]) })
    const id = svc.enqueue(movieRequest(693134, { fallbacks, handPicked: true }))
    svc.start()
    await untilCalls(method, 1)
    await peek(nth(method.calls, 0), 'broken')
    // A hand-picked row never promises another copy on its own.
    await vi.waitFor(() => expect(row(svc, id)).toMatchObject({ state: 'paused', brokenCopy: true, stage: null, nextCopy: false }))
    svc.resume(id)
    await settleMacrotasks()
    expect(state(svc, id)).toBe('paused')
    expect(method.calls).toHaveLength(1)
    expect(method.discards).toEqual([])
  })

  it('"Use another copy" moves to the next copy, and a dead one after it moves on again', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], ffmpeg: ffmpeg([]) })
    const id = svc.enqueue(movieRequest(693134, { fallbacks, handPicked: true }))
    svc.start()
    await untilCalls(method, 1)
    await peek(nth(method.calls, 0), 'broken')
    await vi.waitFor(() => expect(row(svc, id)?.brokenCopy).toBe(true))
    svc.answerCopy(id, 'switch')
    await untilCalls(method, 2)
    expect(nth(method.calls, 1).job.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.B' })
    expect(nth(method.calls, 1).job.checkHead).toBeDefined()
    expect(row(svc, id)).toMatchObject({ brokenCopy: false, nextCopy: true })
    nth(method.calls, 1).fail(new MethodFailure('noSource', 'none'))
    await untilCalls(method, 3)
    expect(nth(method.calls, 2).job.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.C' })
  })

  it('"Keep it and fix it" downloads the same copy without asking again, then fixes it', async () => {
    const method = fakeMethod()
    const svc = build({ methods: [method], ffmpeg: ffmpeg([]) })
    const id = svc.enqueue(movieRequest(693134, { fallbacks, handPicked: true }))
    svc.start()
    await untilCalls(method, 1)
    await peek(nth(method.calls, 0), 'broken')
    await vi.waitFor(() => expect(row(svc, id)?.brokenCopy).toBe(true))
    svc.answerCopy(id, 'keep')
    await untilCalls(method, 2)
    expect(nth(method.calls, 1).job.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.WEB-DL-NTb' })
    expect(nth(method.calls, 1).job.checkHead).toBeUndefined()
    await nth(method.calls, 1).finish(undefined, 'broken')
    await vi.waitFor(() => expect(state(svc, id)).toBe('done'))
    expect(await readFile(movieDest(), 'utf8')).toBe('fixed')
  })

  it('never drops a hand-picked copy by itself, even one with no source', async () => {
    const method = fakeMethod()
    method.failWith(new MethodFailure('noSource', 'none'))
    const svc = build({ methods: [method] })
    const id = svc.enqueue(movieRequest(693134, { fallbacks, handPicked: true }))
    svc.start()
    await vi.waitFor(() => expect(state(svc, id)).toBe('failed'))
    expect(dbRow(id)).toMatchObject({ release: JSON.stringify(movieRequest().release) })
    expect(method.discards).toEqual([])
  })

  it('does not peek at music, nor again at a copy already found fine', async () => {
    const yt = fakeMethod('ytmusic')
    const torrent = fakeMethod()
    const svc = build({ methods: [yt, torrent], ffmpeg: ffmpeg([]) })
    svc.enqueue(albumRequest())
    const id = svc.enqueue(movieRequest())
    svc.start()
    await untilCalls(yt, 1)
    expect(nth(yt.calls, 0).job.checkHead).toBeUndefined()
    await untilCalls(torrent, 1)
    await peek(nth(torrent.calls, 0), 'good')
    svc.pause(id)
    await vi.waitFor(() => expect(state(svc, id)).toBe('paused'))
    svc.resume(id)
    await untilCalls(torrent, 2)
    expect(nth(torrent.calls, 1).job.checkHead).toBeUndefined()
  })
})
