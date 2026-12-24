import { existsSync, readFileSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import { FakeHelper, type FakeTorrent } from '@test/helpers/torrent-fake'
import { createEventBus } from '../../app/events'
import type { Db } from '../../db/database'
import type { HttpRequest, HttpResponse, PoliteClient } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import { CopyQuestion, MethodFailure, type ChosenRelease, type DownloadJob, type FetchedFile, type MethodProgress } from '../downloads/types'
import { PEEK_BYTES } from '../downloads/timestamps'
import { createTorrentEngine, type TorrentEngine } from './index'
import { DAY_MS } from './seeding'

const GB = 1_000_000_000
const hash = (c: string) => c.repeat(40)
const magnetOf = (infohash: string) => `magnet:?xt=urn:btih:${infohash}`

type Seeding = { mode: 'default' | 'forever' | 'off'; hiddenCapLossyGB: number; hiddenCapLosslessGB: number }

interface Harness {
  db: Db
  dir: string
  paths: { userData: string; seeding: string; bin: string }
  fake: FakeHelper
  engine: TorrentEngine
  seeding: Seeding
  /** Settings › Music, as the engine reads it. */
  music: { mode: 'default' | 'custom'; allowLossless: boolean }
  events: ReturnType<typeof createEventBus>
  clock: { t: number }
  httpCalls: string[]
  /** Answers for .torrent downloads by URL; default: the infohash as bytes. */
  torrentFiles: Map<string, HttpResponse | Error>
  makeEngine(): TorrentEngine
  job(spec: JobSpec): DownloadJob
}

interface JobSpec {
  media?: 'movie' | 'tv' | 'music'
  items: { kind: 'movie' | 'episode' | 'song'; title: string; season?: number; episode?: number }[]
  release?: Partial<Extract<ChosenRelease, { source: 'torrent' }>>
  methodState?: unknown
}

let h: Harness
let engines: TorrentEngine[] = []

beforeEach(async () => {
  const dir = await mkdtemp(join(tmpdir(), 'torrent-engine-'))
  const paths = { userData: join(dir, 'userData'), seeding: join(dir, 'seeding'), bin: join(dir, 'bin') }
  await mkdir(paths.userData, { recursive: true })
  const db = createTestDb()
  const fake = new FakeHelper()
  const seeding: Seeding = { mode: 'default', hiddenCapLossyGB: 2, hiddenCapLosslessGB: 5 }
  const music: Harness['music'] = { mode: 'custom', allowLossless: false }
  const clock = { t: Date.parse('2026-03-01T12:00:00Z') }
  const httpCalls: string[] = []
  const torrentFiles = new Map<string, HttpResponse | Error>()
  const http: PoliteClient = {
    request: async (request: HttpRequest) => {
      httpCalls.push(request.url)
      const answer = torrentFiles.get(request.url)
      if (answer instanceof Error) throw answer
      return answer ?? { status: 200, headers: {}, body: new TextEncoder().encode(/hash=([0-9a-f]+)/.exec(request.url)?.[1] ?? '') }
    },
    json: () => Promise.reject(new Error('unused')),
    text: () => Promise.reject(new Error('unused'))
  }
  const events = createEventBus()
  const deps = {
    db,
    http,
    events,
    paths,
    settings: { get: () => ({ seeding, quality: { music } }) },
    dns: {
      lookup: async (host: string) => {
        if (/^[\d.]+$/.test(host)) return [{ address: host, family: 4 }]
        if (host === 'vpn.example') return [{ address: '2001:db8::7', family: 6 }, { address: '10.8.0.1', family: 4 }]
        if (host === 'tracker.example') return [{ address: '203.0.113.5', family: 4 }, { address: '2001:db8::5', family: 6 }]
        if (host === 'blocked.example') throw Object.assign(new Error('private DNS servers unreachable'), { code: 'EPRIVATEDNS' })
        throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${host}`), { code: 'ENOTFOUND' })
      }
    }
  } as unknown as ServiceDeps

  let nextId = 1
  h = {
    db,
    dir,
    paths,
    fake,
    seeding,
    music,
    events,
    clock,
    httpCalls,
    torrentFiles,
    engine: undefined as never,
    makeEngine: () => {
      const engine = createTorrentEngine(deps, {
        launch: fake.launch,
        now: () => clock.t,
        sleep: async () => {},
        restartDelayMs: 0,
        stopGraceMs: 50
      })
      engines.push(engine)
      return engine
    },
    job: (spec) => {
      const id = nextId++
      const media = spec.media ?? 'movie'
      const stamp = new Date(clock.t).toISOString()
      db.prepare(
        `INSERT INTO downloads (id, title, media, target, method, release, state, position, created_at, updated_at)
         VALUES (?, 't', ?, '{}', 'torrent', NULL, 'downloading', ?, ?, ?)`
      ).run(id, media, id, stamp, stamp)
      const items = spec.items.map((item) => {
        const result = db
          .prepare(`INSERT INTO download_items (download_id, item_kind, season, episode, title, state) VALUES (?, ?, ?, ?, ?, 'pending')`)
          .run(id, item.kind, item.season ?? null, item.episode ?? null, item.title)
        return { itemId: Number(result.lastInsertRowid), kind: item.kind, title: item.title, season: item.season ?? null, episode: item.episode ?? null, fileIndex: null }
      })
      return {
        downloadId: id,
        title: 't',
        media,
        target: {} as never,
        release: {
          source: 'torrent',
          rawName: 'Release',
          site: 'example',
          magnet: null,
          torrentUrl: null,
          infohash: null,
          private: false,
          sizeBytes: null,
          ...spec.release
        },
        items,
        methodState: spec.methodState ?? null,
        workDir: join(paths.userData, 'staging', String(id))
      }
    }
  }
  h.engine = h.makeEngine()
})

afterEach(async () => {
  for (const engine of engines) await engine.stop()
  engines = []
  await rm(h.dir, { recursive: true, force: true })
})

/** Lets queued microtasks and timers run. */
const settle = async (rounds = 5) => {
  for (let i = 0; i < rounds; i++) await new Promise((done) => setTimeout(done, 0))
}
async function until(condition: () => boolean, what = 'condition'): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (condition()) return
    await new Promise((done) => setTimeout(done, 1))
  }
  throw new Error(`timed out waiting for ${what}`)
}

const movieTorrent = (infohash = hash('a'), extra: Partial<FakeTorrent> = {}): FakeTorrent => ({
  infohash,
  name: 'Dune.2021.1080p',
  files: [
    { path: 'dune.mkv', size: 4 * GB },
    { path: 'dune.nfo', size: 1000 }
  ],
  ...extra
})

const row = (infohash: string) => h.db.prepare('SELECT * FROM torrents WHERE infohash = ?').get(infohash) as Record<string, unknown> | undefined
const fileRows = (infohash: string) => h.db.prepare('SELECT * FROM torrent_files WHERE infohash = ? ORDER BY file_index').all(infohash) as Record<string, unknown>[]

interface Run {
  job: DownloadJob
  promise: Promise<FetchedFile[]>
  progress: MethodProgress[]
  controller: AbortController
}
function startFetch(job: DownloadJob): Run {
  const progress: MethodProgress[] = []
  const controller = new AbortController()
  const promise = h.engine.fetch(job, (p) => progress.push(p), controller.signal)
  promise.catch(() => {})
  return { job, promise, progress, controller }
}

/** Fetches a movie to completion and leaves it seeding. */
async function seedMovie(infohash = hash('a')): Promise<{ run: Run; files: FetchedFile[] }> {
  h.fake.add(movieTorrent(infohash))
  const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(infohash) } }))
  await until(() => h.fake.live.get(infohash)?.paused === false, 'download start')
  await settle()
  h.fake.finish(infohash)
  const files = await run.promise
  // The engine checks its seeding rules once a download completes; let that finish first.
  await settle()
  return { run, files }
}

describe('fetching', () => {
  it('downloads only the wanted file, reports progress and hands back its path', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.setProgress(hash('a'), 0.5)
    h.fake.finish(hash('a'))
    const files = await run.promise

    expect(files).toEqual([{ itemId: run.job.items[0]!.itemId, path: join(h.paths.userData, 'staging', '1', 'Dune.2021.1080p', 'dune.mkv') }])
    expect(existsSync(files[0]!.path)).toBe(true)
    expect(h.fake.sent('add').at(-1)).toMatchObject({ files: [0], paused: false })
    expect(run.progress.some((p) => p.progress === 0.5 && p.stage === 'downloading')).toBe(true)
    expect(run.progress.at(-1)!.methodState).toMatchObject({ infohash: hash('a'), files: [0] })
    expect(fileRows(hash('a')).map((f) => f.selected)).toEqual([1, 0])
    expect(row(hash('a'))).toMatchObject({ seed_state: 'seeding', downloaded_bytes: 4 * GB })
  })

  it('opens a .torrent file without waiting for peers, and falls back to the magnet link when the site fails', async () => {
    h.fake.add(movieTorrent(hash('b')))
    const url = `https://site.example/get?hash=${hash('b')}`
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { torrentUrl: url, magnet: magnetOf(hash('b')) } }))
    await until(() => h.fake.sent('add').length > 0)
    expect(h.fake.sent('add')[0]!.source).toMatchObject({ type: 'torrentBase64' })
    await until(() => h.fake.live.get(hash('b'))?.paused === false)
    await settle()
    h.fake.finish(hash('b'))
    await run.promise
    expect(row(hash('b'))!.torrent_file).not.toBeNull()

    h.fake.add(movieTorrent(hash('c')))
    h.torrentFiles.set('https://site.example/down', new Error('connection reset'))
    const second = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { torrentUrl: 'https://site.example/down', magnet: magnetOf(hash('c')) } }))
    await until(() => h.fake.sent('add').some((r) => (r.source as { type: string }).type === 'magnet'))
    second.controller.abort()
    await expect(second.promise).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('finds each episode of a season pack whatever order the torrent lists its files in', async () => {
    h.fake.add({
      infohash: hash('d'),
      name: 'Show.S01.1080p',
      files: [
        { path: 'Show.S01E03.1080p.mkv', size: GB },
        { path: 'Show.S01E01.1080p.mkv', size: GB },
        { path: 'Show.S01E02.1080p.mkv', size: GB },
        { path: 'info.txt', size: 10 }
      ]
    })
    const job = h.job({
      media: 'tv',
      items: [
        { kind: 'episode', title: 'One', season: 1, episode: 1 },
        { kind: 'episode', title: 'Three', season: 1, episode: 3 }
      ],
      release: { magnet: magnetOf(hash('d')) }
    })
    const run = startFetch(job)
    await until(() => h.fake.live.get(hash('d'))?.paused === false)
    await settle()
    h.fake.finish(hash('d'))
    const files = await run.promise
    expect(files.map((f) => f.path.split(/[\\/]/).at(-1))).toEqual(['Show.S01E01.1080p.mkv', 'Show.S01E03.1080p.mkv'])
    expect(fileRows(hash('d')).map((f) => f.selected)).toEqual([1, 1, 0, 0])
  })

  it('fails with noSource, and nothing left behind, when the torrent lacks a wanted file', async () => {
    h.fake.add({ infohash: hash('e'), name: 'Show.S02', files: [{ path: 'Show.S02E01.mkv', size: GB }] })
    const run = startFetch(
      h.job({ media: 'tv', items: [{ kind: 'episode', title: 'Two', season: 2, episode: 2 }], release: { magnet: magnetOf(hash('e')) } })
    )
    await expect(run.promise).rejects.toMatchObject({ code: 'noSource' })
    expect(row(hash('e'))).toBeUndefined()
    expect(h.fake.live.size).toBe(0)
  })

  it('fails with noSource when the release has no way to be opened at all', async () => {
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }] }))
    await expect(run.promise).rejects.toBeInstanceOf(MethodFailure)
    await expect(run.promise).rejects.toMatchObject({ code: 'noSource' })
    expect(h.fake.launches).toBe(0)
  })

  it('tells a dead site from an unreachable one when there is no magnet link to fall back on', async () => {
    h.torrentFiles.set('https://site.example/gone', { status: 404, headers: {}, body: new Uint8Array() })
    await expect(startFetch(h.job({ items: [{ kind: 'movie', title: 'x' }], release: { torrentUrl: 'https://site.example/gone' } })).promise).rejects.toMatchObject({
      code: 'noSource'
    })
    h.torrentFiles.set('https://site.example/off', new Error('ECONNRESET'))
    await expect(startFetch(h.job({ items: [{ kind: 'movie', title: 'x' }], release: { torrentUrl: 'https://site.example/off' } })).promise).rejects.toMatchObject({
      code: 'network'
    })
  })

  // YTS gives a .torrent link (its mirrors answer 403 to non-browsers) and the hash, never a magnet.
  it('opens a release its site refuses by its hash, with open trackers so peers turn up without the DHT alone', async () => {
    h.fake.add(movieTorrent(hash('f')))
    h.torrentFiles.set('https://yts.example/torrent/download/F', { status: 403, headers: { 'content-type': 'text/html' }, body: new TextEncoder().encode('<html>blocked</html>') })
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { torrentUrl: 'https://yts.example/torrent/download/F', infohash: hash('f') } }))
    await until(() => h.fake.sent('add').length > 0)
    const source = h.fake.sent('add')[0]!.source as { type: string; uri: string }
    expect(source.type).toBe('magnet')
    expect(source.uri).toMatch(new RegExp(`^magnet:\\?xt=urn:btih:${hash('f')}&dn=Release&tr=`))
    await until(() => h.fake.live.get(hash('f'))?.paused === false)
    await settle()
    h.fake.finish(hash('f'))
    await run.promise
  })

  it('maps the helper’s errors to the failures the queue understands', async () => {
    const cases: [string, string][] = [
      ['metadata_timeout', 'noSource'],
      ['bad_source', 'noSource'],
      ['network', 'network'],
      ['disk_full', 'diskFull'],
      ['internal', 'unknown']
    ]
    for (const [code, failure] of cases) {
      h.fake.add(movieTorrent(hash('a')))
      h.fake.addFailure = () => ({ code, message: `helper says ${code}` })
      const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
      await expect(run.promise, code).rejects.toMatchObject({ code: failure, message: `helper says ${code}` })
    }
  })

  it('fails with the helper’s reason when the torrent errors while downloading', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.fail(hash('a'), 'disk_full', 'No space left on device')
    await expect(run.promise).rejects.toMatchObject({ code: 'diskFull' })
  })

  it('gives up with noSource, and pauses the torrent, when not one byte arrives for ten minutes', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.tick()
    await settle()
    expect(run.progress.at(-1)).toMatchObject({ stage: 'connecting', giveUpAt: h.clock.t + 10 * 60_000 })
    h.clock.t += 10 * 60_000 + 1
    h.fake.tick()
    await expect(run.promise).rejects.toMatchObject({ code: 'noSource' })
    await until(() => h.fake.sent('pause').some((r) => r.infohash === hash('a')), 'torrent paused')
  })

  it('never gives up on a slow torrent that keeps moving', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    for (let p = 0.01; p < 0.9; p += 0.1) {
      h.fake.setProgress(hash('a'), p)
      await settle()
      expect(run.progress.at(-1)!.giveUpAt).toBeUndefined()
      h.clock.t += 15 * 60_000
    }
    h.fake.finish(hash('a'))
    await expect(run.promise).resolves.toHaveLength(1)
  })

  it('gives up with noSource, and pauses the torrent, when stuck at 80% for twenty minutes', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.setProgress(hash('a'), 0.8)
    await settle()
    const stuckSince = h.clock.t
    h.clock.t += 30_000
    h.fake.tick()
    await settle()
    expect(run.progress.at(-1)!.giveUpAt).toBeUndefined()
    h.clock.t += 60_000
    h.fake.tick()
    await settle()
    expect(run.progress.at(-1)!.giveUpAt).toBe(stuckSince + 20 * 60_000)
    h.clock.t = stuckSince + 20 * 60_000 + 1
    h.fake.tick()
    await expect(run.promise).rejects.toMatchObject({ code: 'noSource' })
    await until(() => h.fake.sent('pause').some((r) => r.infohash === hash('a')), 'torrent paused')
  })

  it('pauses the torrent and throws an AbortError when aborted, then resumes from the saved plan without asking again', async () => {
    h.fake.add(movieTorrent())
    const url = `https://site.example/get?hash=${hash('a')}`
    const job = h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { torrentUrl: url } })
    const first = startFetch(job)
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.setProgress(hash('a'), 0.3)
    first.controller.abort()
    await expect(first.promise).rejects.toMatchObject({ name: 'AbortError' })
    await until(() => h.fake.sent('pause').length === 1)
    expect(h.fake.sent('pause')[0]).toMatchObject({ infohash: hash('a') })

    const saved = first.progress.at(-1)!.methodState
    const addsBefore = h.fake.sent('add').length
    const second = startFetch({ ...job, methodState: JSON.parse(JSON.stringify(saved)) })
    await until(() => h.fake.sent('add').length > addsBefore)
    const resumed = h.fake.sent('add').slice(addsBefore)
    expect(resumed).toHaveLength(1)
    expect(resumed[0]).toMatchObject({ source: { type: 'cached', infohash: hash('a') }, paused: false, files: [0] })
    expect(h.httpCalls).toHaveLength(1)
    await settle()
    h.fake.finish(hash('a'))
    await expect(second.promise).resolves.toHaveLength(1)
  })

  it('aborting while the magnet link still waits for peers ends the fetch at once', async () => {
    h.fake.add(movieTorrent())
    h.fake.addFailure = () => null
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    run.controller.abort()
    await expect(run.promise).rejects.toMatchObject({ name: 'AbortError' })
  })

  it('carries on by itself when the helper crashes mid-download', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.crash()
    await until(() => h.fake.launches === 2 && h.fake.live.get(hash('a'))?.paused === false, 'helper restart and re-add')
    expect(h.fake.sent('add').at(-1)).toMatchObject({ source: { type: 'cached', infohash: hash('a') } })
    await settle()
    h.fake.finish(hash('a'))
    await expect(run.promise).resolves.toHaveLength(1)
  })

  it('when the helper lost its copy of the .torrent it opens the one the app kept', async () => {
    h.fake.add(movieTorrent())
    const url = `https://site.example/get?hash=${hash('a')}`
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { torrentUrl: url } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.stored.delete(hash('a'))
    h.fake.crash()
    await until(() => h.fake.launches === 2 && h.fake.live.get(hash('a'))?.paused === false, 'restart')
    expect(h.fake.sent('add').at(-1)!.source).toMatchObject({ type: 'torrentBase64' })
    await settle()
    h.fake.finish(hash('a'))
    await run.promise
  })

  it('gives up with a failure after the helper keeps dying', async () => {
    h.fake.add(movieTorrent())
    h.fake.addFailure = (args) => {
      if (args.paused === false) queueMicrotask(() => h.fake.crash())
      return null
    }
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await expect(run.promise).rejects.toMatchObject({ code: 'unknown' })
    expect(h.fake.launches).toBeGreaterThan(2)
  })

  it('says how to get the helper when its program is missing', async () => {
    const engine = createTorrentEngine(
      { db: h.db, http: {} as PoliteClient, events: createEventBus(), paths: h.paths, settings: { get: () => ({ seeding: h.seeding, quality: { music: { allowLossless: false } } }) } } as unknown as ServiceDeps,
      { sleep: async () => {} }
    )
    await expect(engine.start()).resolves.toBeUndefined()
    h.fake.add(movieTorrent())
    const job = h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } })
    await expect(engine.fetch(job, () => {}, new AbortController().signal)).rejects.toMatchObject({
      name: 'MethodFailure',
      message: expect.stringContaining('pnpm build:helper')
    })
    await engine.stop()
  })
})

describe('checking the head of a copy', () => {
  const movieJob = (infohash: string, checkHead?: DownloadJob['checkHead']): DownloadJob => ({
    ...h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(infohash) } }),
    checkHead
  })

  it('hands the head of the first wanted file to checkHead before the rest arrives, saying it is checking the copy', async () => {
    // The film is the torrent's second file: the head must be read from the right one.
    h.fake.add(movieTorrent(hash('a'), { files: [{ path: 'dune.nfo', size: 1000 }, { path: 'dune.mkv', size: 4 * GB }] }))
    const verdict = Promise.withResolvers<void>()
    const looked: { path: string; content: string; progress: number }[] = []
    const checkHead = (path: string) => {
      looked.push({ path, content: readFileSync(path, 'utf8'), progress: h.fake.liveOf(hash('a')).progress })
      return verdict.promise
    }
    const run = startFetch(movieJob(hash('a'), checkHead))
    await until(() => looked.length > 0, 'head checked')

    const head = join(run.job.workDir, `.head-${run.job.items[0]!.itemId}.peek`)
    expect(looked).toEqual([{ path: head, content: 'h'.repeat(64), progress: 0 }])
    expect(h.fake.sent('readHead')).toEqual([expect.objectContaining({ infohash: hash('a'), fileIndex: 1, bytes: PEEK_BYTES, path: head })])
    // The rest keeps downloading meanwhile; the row still says it is checking.
    expect(h.fake.liveOf(hash('a')).paused).toBe(false)
    h.fake.setProgress(hash('a'), 0.02)
    await settle()
    expect(run.progress.at(-1)).toMatchObject({ progress: 0.02, stage: 'checking' })

    verdict.resolve()
    await settle()
    expect(existsSync(head)).toBe(false)
    h.fake.setProgress(hash('a'), 0.5)
    await settle()
    expect(run.progress.at(-1)).toMatchObject({ progress: 0.5, stage: 'downloading' })
    h.fake.finish(hash('a'))
    await expect(run.promise).resolves.toHaveLength(1)
    expect(h.fake.sent('readHead')).toHaveLength(1)
  })

  it('lets a broken copy and a question for the person through unchanged, and pauses the torrent', async () => {
    const errors: [string, Error][] = [
      [hash('a'), new MethodFailure('brokenTimestamps', '412 of 1499 gaps collapsed')],
      [hash('b'), new CopyQuestion('broken timing')]
    ]
    for (const [infohash, error] of errors) {
      h.fake.add(movieTorrent(infohash))
      const run = startFetch(movieJob(infohash, () => Promise.reject(error)))
      await expect(run.promise).rejects.toBe(error)
      await until(() => h.fake.sent('pause').some((r) => r.infohash === infohash), 'torrent paused')
      expect(existsSync(join(run.job.workDir, `.head-${run.job.items[0]!.itemId}.peek`))).toBe(false)
    }
  })

  it('reads no head and never says checking when the queue does not ask for a look', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(movieJob(hash('a')))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.finish(hash('a'))
    await expect(run.promise).resolves.toHaveLength(1)
    expect(h.fake.sent('readHead')).toEqual([])
    expect(run.progress.some((p) => p.stage === 'checking')).toBe(false)
  })

  it('gives up with noSource when no one shares even the head, cancelling the read', async () => {
    h.fake.add(movieTorrent())
    h.fake.holdHeads = true
    const checkHead = vi.fn(async () => {})
    const run = startFetch(movieJob(hash('a'), checkHead))
    await until(() => h.fake.sent('readHead').length > 0, 'head asked for')
    await settle()
    h.fake.tick()
    await settle()
    expect(run.progress.at(-1)).toMatchObject({ stage: 'checking', giveUpAt: h.clock.t + 10 * 60_000 })
    h.clock.t += 10 * 60_000 + 1
    h.fake.tick()
    await expect(run.promise).rejects.toMatchObject({ code: 'noSource' })
    await until(() => h.fake.sent('cancel').some((r) => r.target === h.fake.sent('readHead')[0]!.id), 'head read cancelled')
    expect(h.fake.sent('pause').some((r) => r.infohash === hash('a'))).toBe(true)
    expect(checkHead).not.toHaveBeenCalled()
  })

  it('reads the head again when the helper crashed before the look was done', async () => {
    h.fake.add(movieTorrent())
    h.fake.holdHeads = true
    const checkHead = vi.fn(async () => {})
    const run = startFetch(movieJob(hash('a'), checkHead))
    await until(() => h.fake.sent('readHead').length > 0, 'head asked for')
    h.fake.holdHeads = false
    h.fake.crash()
    await until(() => checkHead.mock.calls.length > 0, 'head checked after the restart')
    await settle()
    h.fake.finish(hash('a'))
    await expect(run.promise).resolves.toHaveLength(1)
    expect(h.fake.sent('readHead')).toHaveLength(2)
    expect(checkHead).toHaveBeenCalledOnce()
  })
})

describe('seeding policy at completion', () => {
  it('default: stops after uploading as much as was downloaded or after 14 days', async () => {
    await seedMovie()
    const limits = h.fake.sent('setLimits').at(-1)!.limits
    expect(limits).toEqual({ stopAtUploadedBytes: 4 * GB, stopAtEpochMs: h.clock.t + 14 * DAY_MS })
    expect(row(hash('a'))).toMatchObject({ seed_state: 'seeding' })
    expect(h.fake.live.has(hash('a'))).toBe(true)
  })

  it('forever: no limit is set', async () => {
    h.seeding.mode = 'forever'
    await seedMovie()
    expect(h.fake.sent('setLimits').at(-1)!.limits).toBeNull()
  })

  it('off: the helper lets go of the torrent at once and the files stay', async () => {
    h.seeding.mode = 'off'
    const { files } = await seedMovie()
    expect(h.fake.live.has(hash('a'))).toBe(false)
    expect(h.fake.sent('remove').at(-1)).not.toMatchObject({ deleteFiles: true })
    expect(existsSync(files[0]!.path)).toBe(true)
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'seedingOff' })
  })

  it('records the end of seeding when the helper reports a reached limit', async () => {
    await seedMovie()
    h.fake.limitReached(hash('a'), 'ratio')
    await until(() => row(hash('a'))!.seed_state === 'stopped')
    expect(row(hash('a'))!.stop_reason).toBe('ratio')
    // The helper already forgot it by itself: nothing to remove again.
    expect(h.fake.sent('remove')).toHaveLength(0)
  })
})

describe('music and the hidden folder', () => {
  const album = (infohash: string, sizeEach: number, extra: Partial<FakeTorrent> = {}): FakeTorrent => ({
    infohash,
    name: 'Artist - Album',
    files: [
      { path: '01 - Intro.flac', size: sizeEach },
      { path: '02 - Song.flac', size: sizeEach },
      { path: 'cover.jpg', size: 1000 }
    ],
    ...extra
  })
  const songs = [
    { kind: 'song' as const, title: 'Intro' },
    { kind: 'song' as const, title: 'Song' }
  ]

  async function fetchAlbum(infohash: string): Promise<{ run: Run; files: FetchedFile[] }> {
    const run = startFetch(h.job({ media: 'music', items: songs, release: { magnet: magnetOf(infohash) } }))
    await until(() => h.fake.live.get(infohash)?.paused === false)
    await settle()
    h.fake.finish(infohash)
    return { run, files: await run.promise }
  }

  it('downloads into the hidden folder and seeds from there for 7 days', async () => {
    h.fake.add(album(hash('a'), 100_000_000))
    const { files } = await fetchAlbum(hash('a'))
    expect(files.every((f) => f.path.startsWith(join(h.paths.seeding, hash('a'))))).toBe(true)
    expect(fileRows(hash('a')).map((f) => f.hidden)).toEqual([1, 1, 0])
    expect(h.fake.sent('setLimits').at(-1)!.limits).toMatchObject({ stopAtEpochMs: h.clock.t + 7 * DAY_MS })
  })

  it('skips the hidden folder, and seeding, when it would pass the size cap', async () => {
    h.fake.add(album(hash('a'), 1.5 * GB))
    const { files } = await fetchAlbum(hash('a'))
    expect(files.every((f) => f.path.startsWith(join(h.paths.userData, 'staging')))).toBe(true)
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'hiddenCap' })
    expect(h.fake.live.size).toBe(0)
  })

  it('exempts private sites from the cap', async () => {
    h.fake.add(album(hash('a'), 1.5 * GB, { private: true }))
    const { files } = await fetchAlbum(hash('a'))
    expect(files[0]!.path.startsWith(join(h.paths.seeding, hash('a')))).toBe(true)
    expect(row(hash('a'))).toMatchObject({ seed_state: 'seeding', private: 1 })
  })

  it('counts what is already seeding hidden against the cap', async () => {
    h.fake.add(album(hash('a'), 700_000_000))
    await fetchAlbum(hash('a'))
    expect(h.engine.hiddenRoom(500_000_000, { private: false })).toBe(true)
    expect(h.engine.hiddenRoom(700_000_000, { private: false })).toBe(false)
    expect(h.engine.hiddenRoom(10 * GB, { private: true })).toBe(true)
    h.seeding.hiddenCapLossyGB = 10
    expect(h.engine.hiddenRoom(700_000_000, { private: false })).toBe(true)
  })

  describe('the hidden folder cap follows Allow lossless only in Customize', () => {
    // Lossy cap 2 GB, lossless cap 5 GB: a 3 GB album fits only under the lossless cap.
    const room = () => h.engine.hiddenRoom(3 * GB, { private: false })

    it('Customize with the box ticked: the lossless cap', () => {
      h.music.allowLossless = true
      expect(room()).toBe(true)
    })

    it('Customize with the box clear: the lossy cap', () => {
      expect(room()).toBe(false)
    })

    it('Use defaults: the lossy cap, even when the stored flag is true', () => {
      h.music.mode = 'default'
      h.music.allowLossless = true
      expect(room()).toBe(false)
    })
  })

  it('movies never go to the hidden folder', async () => {
    const { files } = await seedMovie()
    expect(files[0]!.path.startsWith(h.paths.seeding)).toBe(false)
    expect(fileRows(hash('a')).every((f) => f.hidden === 0)).toBe(true)
  })

  it('removes the hidden folder once seeding ended and the download is done', async () => {
    h.fake.add(album(hash('a'), 100_000_000))
    await fetchAlbum(hash('a'))
    h.db.prepare("UPDATE downloads SET state = 'done'").run()
    h.fake.limitReached(hash('a'), 'time')
    await until(() => row(hash('a'))!.seed_state === 'gone')
    expect(existsSync(join(h.paths.seeding, hash('a')))).toBe(false)
  })

  it('keeps the hidden folder while the queue is still moving files out of it', async () => {
    h.fake.add(album(hash('a'), 100_000_000))
    await fetchAlbum(hash('a'))
    h.fake.limitReached(hash('a'), 'time')
    await until(() => row(hash('a'))!.seed_state === 'stopped')
    await settle()
    expect(existsSync(join(h.paths.seeding, hash('a')))).toBe(true)
  })
})

describe('after the queue placed the files', () => {
  it('keeps serving renamed files from their new place', async () => {
    const { run, files } = await seedMovie()
    const to = join(h.dir, 'Movies', 'Dune (2021)', 'Dune (2021).mkv')
    await mkdir(join(to, '..'), { recursive: true })
    await writeFile(to, 'moved')
    await h.engine.afterPlaced(run.job, [{ itemId: run.job.items[0]!.itemId, from: files[0]!.path, to, kept: false }])
    expect(h.fake.sent('relocate')).toHaveLength(1)
    expect(h.fake.sent('relocate')[0]).toMatchObject({ infohash: hash('a'), files: [{ index: 0, path: to }] })
    expect(fileRows(hash('a'))[0]!.current_path).toBe(to)
    await settle()
    expect(row(hash('a'))!.seed_state).toBe('seeding')
  })

  it('leaves a file the queue only copied where it is', async () => {
    const { run, files } = await seedMovie()
    await h.engine.afterPlaced(run.job, [{ itemId: run.job.items[0]!.itemId, from: files[0]!.path, to: join(h.dir, 'copy.mkv'), kept: true }])
    expect(h.fake.sent('relocate')).toHaveLength(0)
    expect(fileRows(hash('a'))[0]!.current_path).toBe(files[0]!.path)
  })

  it('relocate by hand updates helper and records, and can flag the files as hidden or not', async () => {
    const { run, files } = await seedMovie()
    const to = join(h.paths.seeding, 'x.mkv')
    await h.engine.relocate(run.job.downloadId, [{ from: files[0]!.path, to }], { hidden: true })
    expect(fileRows(hash('a'))[0]).toMatchObject({ current_path: to, hidden: 1 })
  })

  it('stops seeding when the user deleted the file', async () => {
    const { files } = await seedMovie()
    await rm(files[0]!.path)
    await h.engine.enforceSeeding()
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'fileGone' })
    expect(h.fake.live.has(hash('a'))).toBe(false)
  })
})

describe('enforcing the rules', () => {
  it('stops at ratio 1.0 counting what the helper uploaded', async () => {
    await seedMovie()
    h.fake.upload(hash('a'), 4 * GB)
    await h.engine.enforceSeeding()
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'ratio' })
  })

  it('keeps seeding below ratio', async () => {
    await seedMovie()
    h.fake.upload(hash('a'), GB)
    await h.engine.enforceSeeding()
    expect(row(hash('a'))!.seed_state).toBe('seeding')
    // The helper counts uploads per run, so the limit it was given stays the same within a run.
    expect(h.fake.sent('setLimits').at(-1)!.limits).toMatchObject({ stopAtUploadedBytes: 4 * GB })
  })

  it('stops after 14 days, 7 for the hidden folder', async () => {
    await seedMovie()
    h.clock.t += 13 * DAY_MS
    await h.engine.enforceSeeding()
    expect(row(hash('a'))!.seed_state).toBe('seeding')
    h.clock.t += 2 * DAY_MS
    await h.engine.enforceSeeding()
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'time' })
  })

  it('applies a changed seeding choice to what is already seeding', async () => {
    await seedMovie()
    h.seeding.mode = 'forever'
    await h.engine.enforceSeeding()
    expect(h.fake.sent('setLimits').at(-1)!.limits).toBeNull()
    expect(row(hash('a'))!.seed_state).toBe('seeding')
    h.seeding.mode = 'off'
    await h.engine.enforceSeeding()
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'seedingOff' })
  })

  it('notices a torrent the helper reports as broken', async () => {
    await seedMovie()
    h.fake.fail(hash('a'), 'io', 'checksum')
    await h.engine.enforceSeeding()
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'recheckFailed' })
  })

  it('stopSeeding ends it for the user and can delete the files', async () => {
    const { run, files } = await seedMovie()
    await h.engine.stopSeeding(run.job.downloadId, { deleteFiles: true })
    expect(h.fake.sent('remove').at(-1)).toMatchObject({ infohash: hash('a'), deleteFiles: true })
    expect(row(hash('a'))).toMatchObject({ seed_state: 'stopped', stop_reason: 'user' })
    expect(files).toHaveLength(1)
  })

  it('discard drops a half-done download: torrent, files, hidden folder and record', async () => {
    h.fake.add({
      infohash: hash('a'),
      name: 'Artist - Album',
      files: [
        { path: '01 - Intro.flac', size: 1000 },
        { path: '02 - Song.flac', size: 1000 }
      ]
    })
    const job = h.job({
      media: 'music',
      items: [
        { kind: 'song', title: 'Intro' },
        { kind: 'song', title: 'Song' }
      ],
      release: { magnet: magnetOf(hash('a')) }
    })
    const run = startFetch(job)
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.setProgress(hash('a'), 0.4)
    run.controller.abort()
    await expect(run.promise).rejects.toMatchObject({ name: 'AbortError' })
    await mkdir(join(h.paths.seeding, hash('a')), { recursive: true })
    await h.engine.discard({ ...job, methodState: run.progress.at(-1)!.methodState })
    expect(h.fake.sent('remove').at(-1)).toMatchObject({ infohash: hash('a'), deleteFiles: true })
    expect(existsSync(join(h.paths.seeding, hash('a')))).toBe(false)
    expect(row(hash('a'))).toBeUndefined()
  })
})

describe('restoring seeding after a restart', () => {
  /** Fetches a movie, lets the queue move it, shuts the engine down. Returns where the file now is. */
  async function seedThenQuit(): Promise<string> {
    const { run, files } = await seedMovie()
    const to = join(h.dir, 'Movies', 'Dune.mkv')
    await mkdir(join(to, '..'), { recursive: true })
    await writeFile(to, 'moved')
    await h.engine.afterPlaced(run.job, [{ itemId: run.job.items[0]!.itemId, from: files[0]!.path, to, kept: false }])
    await h.engine.stop()
    h.engine = h.makeEngine()
    h.fake.requests.length = 0
    return to
  }

  it('starts nothing when nothing seeds', async () => {
    await h.engine.start()
    expect(h.fake.launches).toBe(0)
  })

  it('serves the files from where the app keeps them, checking before it uploads a byte', async () => {
    const to = await seedThenQuit()
    h.fake.checkingPolls = 2
    await h.engine.start()
    await until(() => h.fake.sent('add').length === 2, 'restore')
    const [probe, serve] = h.fake.sent('add')
    expect(probe).toMatchObject({ paused: true, files: [0], pathOverrides: [{ index: 0, path: to }], source: { type: 'cached' } })
    expect(String(probe!.folder)).toContain(join('torrent', 'scratch', hash('a')))
    // Nothing selected: the helper can only serve what is on disk, never download over it.
    expect(serve).toMatchObject({ paused: false, files: [] })
    expect(row(hash('a'))!.seed_state).toBe('seeding')
    expect(h.fake.sent('status').length).toBeGreaterThan(2)
  })

  it('gives up on a torrent whose file was deleted while the app was closed', async () => {
    const to = await seedThenQuit()
    await rm(to)
    await h.engine.start()
    await until(() => row(hash('a'))!.seed_state === 'stopped')
    expect(row(hash('a'))!.stop_reason).toBe('fileGone')
    expect(h.fake.sent('add')).toHaveLength(0)
  })

  it('refuses to seed a file that no longer matches the torrent', async () => {
    await seedThenQuit()
    h.fake.unverified.set(hash('a'), 5000)
    await h.engine.start()
    await until(() => row(hash('a'))!.seed_state === 'stopped')
    expect(row(hash('a'))!.stop_reason).toBe('recheckFailed')
    expect(h.fake.live.has(hash('a'))).toBe(false)
    expect(h.fake.sent('add')).toHaveLength(1)
  })

  it('tolerates the pieces it shares with files it does not keep', async () => {
    await seedThenQuit()
    // One boundary between the kept video and the unkept nfo: one piece (1000 bytes) may be lost.
    h.fake.unverified.set(hash('a'), 1000)
    await h.engine.start()
    await until(() => h.fake.sent('add').length === 2)
    expect(row(hash('a'))!.seed_state).toBe('seeding')
  })

  it('opens the kept .torrent, or the magnet link, when the helper lost its copy', async () => {
    await seedThenQuit()
    h.fake.stored.delete(hash('a'))
    await h.engine.start()
    await until(() => h.fake.sent('add').length === 3, 'fallback add')
    expect(h.fake.sent('add')[1]!.source).toMatchObject({ type: 'magnet' })
  })

  it('applies a limit that already ran out while the app was closed', async () => {
    await seedThenQuit()
    h.clock.t += 20 * DAY_MS
    await h.engine.start()
    await until(() => row(hash('a'))!.seed_state === 'stopped')
    expect(row(hash('a'))!.stop_reason).toBe('time')
    expect(h.fake.sent('add')).toHaveLength(0)
  })

  it('does not throw when the helper cannot be started', async () => {
    await seedThenQuit()
    h.fake.protocol = 99
    await expect(h.engine.start()).resolves.toBeUndefined()
    expect(row(hash('a'))!.seed_state).toBe('seeding')
  })

  it('remembers the bytes uploaded so far across a restart', async () => {
    h.fake.add(movieTorrent())
    const run = startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false)
    await settle()
    h.fake.finish(hash('a'))
    await run.promise
    h.fake.upload(hash('a'), 1234)
    await h.engine.stop()
    expect(row(hash('a'))!.uploaded_bytes).toBe(1234)

    // After a restart the helper counts from zero again: it is only asked for what is left to upload.
    h.engine = h.makeEngine()
    h.fake.requests.length = 0
    await h.engine.start()
    await until(() => h.fake.sent('add').length >= 2, 'restore')
    expect(h.fake.sent('add')[0]!.limits).toMatchObject({ stopAtUploadedBytes: 4 * GB - 1234 })
  })
})

describe('the helper start', () => {
  it('starts the helper with its state folder only', async () => {
    h.fake.add(movieTorrent())
    startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.launches === 1, 'helper start')
    expect(h.fake.launchArgs[0]).toEqual(['--state-dir', join(h.paths.userData, 'torrent')])
  })

  it('leaves a running helper alone when settings change', async () => {
    h.fake.add(movieTorrent())
    await h.engine.start()
    startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.live.get(hash('a'))?.paused === false, 'download start')
    h.events.emit('settings.changed', {} as never)
    await settle()
    expect(h.fake.launches).toBe(1)
  })
})

describe('names the helper needs', () => {
  it('are looked up with private DNS and answered with the addresses, or why there are none', async () => {
    await h.engine.start()
    h.fake.add(movieTorrent())
    startFetch(h.job({ items: [{ kind: 'movie', title: 'Dune' }], release: { magnet: magnetOf(hash('a')) } }))
    await until(() => h.fake.launches === 1 && h.fake.sent('hello').length === 1, 'helper start')
    h.fake.emit({ event: 'resolve', query: 1, host: 'tracker.example' })
    h.fake.emit({ event: 'resolve', query: 2, host: 'gone.example' })
    h.fake.emit({ event: 'resolve', query: 3, host: 'blocked.example' })
    await until(() => h.fake.sent('resolved').length === 3, 'three answers')
    const answers = Object.fromEntries(h.fake.sent('resolved').map(({ query, addresses, error }) => [query as number, { addresses, error }]))
    expect(answers).toEqual({
      1: { addresses: ['203.0.113.5', '2001:db8::5'], error: null },
      2: { addresses: [], error: 'notFound' },
      3: { addresses: [], error: 'unreachable' }
    })
  })
})
