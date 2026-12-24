// Pieces for testing the debrid slice: a settings service over a fake keyring, a PoliteClient over
// a replay script, and a fake download host that understands Range requests.
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { defaultSettings } from '../../src/shared/types'
import { createEventBus } from '../../src/main/app/events'
import { createPoliteClient } from '../../src/main/http/polite'
import { createSecretStore, type Cipher } from '../../src/main/services/settings/secrets'
import { createSettingsService } from '../../src/main/services/settings'
import type { ServiceDeps } from '../../src/main/services/deps'
import type { FileFetch } from '../../src/main/services/debrid/download'
import type { Replay } from './http'
import { createTestDb } from './db'
import { testDns } from './dns'

const plain: Cipher = {
  available: () => false,
  encrypt: (s) => new TextEncoder().encode(s),
  decrypt: (d) => new TextDecoder().decode(d)
}

export function debridDeps(replay: Replay, service: 'realdebrid' | 'alldebrid' = 'realdebrid', key: string | null = 'KEY123') {
  const db = createTestDb()
  const events = createEventBus()
  const secrets = createSecretStore(db, plain)
  const settings = createSettingsService({
    db,
    events,
    secrets,
    defaults: defaultSettings({ movies: '/m', tv: '/t', music: '/u', books: '/b' })
  })
  settings.update({ debrid: { service } })
  if (key) settings.setSecret('debridKey', key)
  const deps: ServiceDeps = {
    db,
    events,
    settings,
    paths: { userData: '/tmp/unused', seeding: '/tmp/unused', bin: '/tmp/unused' },
    http: createPoliteClient({ transport: replay.transport, sleep: async () => {}, baseDelayMs: 0 }),
    dns: testDns
  }
  return { deps, db, settings }
}

/** A row in downloads, so http_parts rows can point at it. */
export function insertDownload(db: ReturnType<typeof createTestDb>, id = 1): void {
  db.prepare(
    `INSERT INTO downloads (id, title, media, target, method, state, position, created_at, updated_at)
     VALUES (?, 'Test', 'movie', '{"kind":"movie","tmdbId":1}', 'debrid', 'downloading', 1, '2026-10-20T00:00:00Z', '2026-10-20T00:00:00Z')`
  ).run(id)
}

export const workDir = (): string => mkdtempSync(join(tmpdir(), 'babi-debrid-'))

/** Deterministic bytes: byte i = (i * 7 + seed) % 251. */
export function bytes(length: number, seed = 0): Uint8Array {
  const out = new Uint8Array(length)
  for (let i = 0; i < length; i++) out[i] = (i * 7 + seed) % 251
  return out
}

export interface CdnRequest {
  url: string
  range: string | null
  /** Inclusive byte range asked for, when a Range header was sent. */
  from?: number
  to?: number
}

export interface CdnOptions {
  /** Ignore Range and always answer 200 with the whole file. */
  ignoreRange?: boolean
  /** Answer this status (no body) for the n-th request (0-based) of a url. */
  statusAt?: (url: string, n: number) => number | undefined
  /** Cut the body of the n-th request after this many bytes by erroring the stream. */
  dropAt?: (url: string, n: number) => number | undefined
  /** Stop sending the body of the n-th request after this many bytes, without closing the connection. */
  hangAt?: (url: string, n: number) => number | undefined
  /** Called with each request before it is answered; may throw to simulate a network failure. */
  onRequest?: (request: CdnRequest, n: number) => Promise<void> | void
}

export interface Cdn {
  fetch: FileFetch
  requests: CdnRequest[]
}

export function fakeCdn(files: Record<string, Uint8Array>, options: CdnOptions = {}): Cdn {
  const requests: CdnRequest[] = []
  const seen = new Map<string, number>()
  const fetch: FileFetch = async (url, init) => {
    const data = files[url]
    const n = seen.get(url) ?? 0
    seen.set(url, n + 1)
    const range = init.headers.range ?? null
    const match = range ? /^bytes=(\d+)-(\d+)$/.exec(range) : null
    const request: CdnRequest = { url, range, from: match ? Number(match[1]) : undefined, to: match ? Number(match[2]) : undefined }
    requests.push(request)
    if (init.signal.aborted) throw init.signal.reason
    await options.onRequest?.(request, n)
    const status = options.statusAt?.(url, n)
    if (status !== undefined) return new Response(null, { status })
    if (!data) return new Response(null, { status: 404 })
    if (!match || options.ignoreRange)
      return new Response(Buffer.from(data), { status: 200, headers: { 'content-length': String(data.length) } })
    const from = request.from!
    const to = Math.min(request.to!, data.length - 1)
    const slice = data.subarray(from, to + 1)
    const drop = options.dropAt?.(url, n)
    const hang = options.hangAt?.(url, n)
    const pieces: Uint8Array[] = []
    const limit = Math.min(drop ?? slice.length, hang ?? slice.length, slice.length)
    for (let at = 0; at < limit; at += 1024) pieces.push(slice.subarray(at, Math.min(limit, at + 1024)))
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        init.signal.addEventListener('abort', () => controller.error(init.signal.reason), { once: true })
      },
      pull(controller) {
        const piece = pieces.shift()
        if (piece) controller.enqueue(piece)
        else if (hang !== undefined && hang < slice.length) return new Promise<void>(() => {})
        else if (drop !== undefined && drop < slice.length) controller.error(new TypeError('terminated'))
        else controller.close()
      }
    })
    return new Response(body, {
      status: 206,
      headers: { 'content-range': `bytes ${from}-${to}/${data.length}`, 'content-length': String(slice.length) }
    })
  }
  return { fetch, requests }
}

import type { DownloadJob, JobItem, MethodProgress } from '../../src/main/services/downloads/types'

/** An item as tests write it: the title, season and episode only when the test is about matching. */
export type JobItemSpec = Pick<JobItem, 'itemId' | 'kind' | 'fileIndex'> & Partial<JobItem>

export const jobItem = (spec: JobItemSpec): JobItem => ({ title: 'Test', season: null, episode: null, ...spec })

export function debridJob(dir: string, over: Omit<Partial<DownloadJob>, 'items'> & { items?: JobItemSpec[] } = {}): DownloadJob {
  const { items, ...rest } = over
  return {
    downloadId: 1,
    title: 'Test',
    media: 'movie',
    target: { kind: 'movie', tmdbId: 1 },
    release: {
      source: 'torrent',
      rawName: 'Test.1080p',
      site: 'test',
      magnet: 'magnet:?xt=urn:btih:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00',
      torrentUrl: null,
      infohash: 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00',
      private: false,
      sizeBytes: null
    },
    items: (items ?? [{ itemId: 1, kind: 'movie', fileIndex: null }]).map(jobItem),
    methodState: null,
    workDir: dir,
    ...rest
  }
}

/** Records what a method reports; `last` is the latest report. */
export function recorder() {
  const reports: MethodProgress[] = []
  return {
    reports,
    report: (p: MethodProgress) => void reports.push(p),
    get last() {
      return reports.at(-1)
    }
  }
}

/** Fake clock for the polling loops: sleeping advances time instead of waiting. */
export function fakeClock(start = Date.parse('2026-10-20T10:00:00Z')) {
  let t = start
  return {
    now: () => t,
    sleep: async (ms: number) => void (t += ms),
    advance: (ms: number) => void (t += ms)
  }
}
