// Test kit for the music catalog: a fake clock, a router that plays the MusicBrainz / ListenBrainz
// answers recorded in test/fixtures/music-catalog/, and a catalog wired to them. No test reaches the
// network: every request goes to the router, which fails on anything it was not told about.
import type { Db } from '../../src/main/db/database'
import { openDatabase } from '../../src/main/db/database'
import { createEventBus } from '../../src/main/app/events'
import type { EventMap, EventName } from '../../src/shared/ipc/events'
import { createPoliteClient, type HttpRequest, type HttpResponse } from '../../src/main/http/polite'
import { createMusicCatalog, type MusicCatalogService } from '../../src/main/services/music-catalog'
import { createTestDb } from './db'
import { fixture } from './http'
import { testDns } from './dns'

/** Sleep advances time instantly and records each wait. */
export function fakeClock(start = 1_800_000_000_000) {
  let t = start
  const waits: number[] = []
  return {
    now: () => t,
    sleep: async (ms: number) => {
      waits.push(ms)
      t += ms
    },
    advance: (ms: number) => {
      t += ms
    },
    waits
  }
}
export type FakeClock = ReturnType<typeof fakeClock>

export const json = (name: string): unknown => JSON.parse(fixture('music-catalog', name))

export interface Route {
  /** Substring of the URL, or a predicate on the request. */
  match: string | ((req: HttpRequest) => boolean)
  status?: number
  headers?: Record<string, string>
  body?: unknown
  /** Several answers in turn (the last one repeats). */
  replies?: { status?: number; headers?: Record<string, string>; body?: unknown }[]
  /** Keeps the request under way until it resolves (a slow answer); the request's signal ends it, as fetch would. */
  hold?: () => Promise<void>
}

export interface Logged {
  url: string
  method: string
  body: string | undefined
  at: number
  host: string
}

const encode = (body: unknown): Uint8Array =>
  body instanceof Uint8Array ? body : new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body ?? null))

/** First matching route answers; a request nobody scripted fails the test. */
export function router(routes: Route[], clock: FakeClock) {
  const log: Logged[] = []
  const used = new Map<Route, number>()
  const transport = async (req: HttpRequest): Promise<HttpResponse> => {
    log.push({ url: req.url, method: req.method ?? 'GET', body: typeof req.body === 'string' ? req.body : undefined, at: clock.now(), host: new URL(req.url).host })
    const route = routes.find((r) => (typeof r.match === 'string' ? req.url.includes(r.match) : r.match(req)))
    if (!route) throw new Error(`Unscripted request: ${req.method ?? 'GET'} ${req.url}`)
    const n = used.get(route) ?? 0
    used.set(route, n + 1)
    if (route.hold) {
      const { promise: aborted, reject } = Promise.withResolvers<never>()
      aborted.catch(() => undefined)
      req.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true })
      await Promise.race([route.hold(), aborted])
    }
    const reply = route.replies ? route.replies[Math.min(n, route.replies.length - 1)]! : route
    return { status: reply.status ?? 200, headers: reply.headers ?? {}, body: encode(reply.body) }
  }
  return { transport, log }
}

export const insertSongHistory = (db: Db, recordingId: string, albumId: string): void => {
  db.prepare("INSERT INTO history (item_kind, recording_id, album_id, title, method, dest_path, downloaded_at) VALUES ('song', ?, ?, 'x', 'ytmusic', '/music/x.mp3', '2026-10-20T00:00:00Z')").run(recordingId, albumId)
}

/** One emitted event, its payload typed by its name. */
export type Emitted = { [E in EventName]: { event: E; payload: EventMap[E] } }[EventName]

export interface Kit {
  catalog: MusicCatalogService
  clock: FakeClock
  log: Logged[]
  db: Db
  cacheDb: Db
  events: Emitted[]
  /** Resolves at the first event (already emitted or still to come) that passes `test`. */
  until(test: (e: Emitted) => boolean): Promise<void>
  /** A second catalog over the same cache file, as after an app restart. */
  restart(): MusicCatalogService
}

export function musicKit(routes: Route[], options: { fanartKey?: string | null; clock?: FakeClock } = {}): Kit {
  const clock = options.clock ?? fakeClock()
  const { transport, log } = router(routes, clock)
  const db = createTestDb()
  const cacheDb = openDatabase(':memory:')
  const events: Emitted[] = []
  const waiting = new Set<{ test: (e: Emitted) => boolean; resolve: () => void }>()
  const bus = createEventBus()
  bus.subscribe((event, payload) => {
    // The listener is generic over the name, so TypeScript cannot pair the two by itself.
    const emitted = { event, payload } as Emitted
    events.push(emitted)
    for (const w of waiting) {
      if (!w.test(emitted)) continue
      waiting.delete(w)
      w.resolve()
    }
  })
  const until = (test: (e: Emitted) => boolean): Promise<void> => {
    if (events.some(test)) return Promise.resolve()
    const { promise, resolve } = Promise.withResolvers<void>()
    waiting.add({ test, resolve })
    return promise
  }
  const http = createPoliteClient({ transport, now: clock.now, sleep: clock.sleep })
  const make = () =>
    createMusicCatalog(
      {
        db,
        http,
        events: bus,
        paths: { userData: '/nonexistent', seeding: '/nonexistent', bin: '/nonexistent' },
        settings: { secret: () => options.fanartKey ?? null } as never,
        dns: testDns
      },
      { cacheDb, now: clock.now, sleep: clock.sleep }
    )
  return { catalog: make(), clock, log, db, cacheDb, events, until, restart: make }
}

// ── ids used by the fixtures (same scheme as the recorded answers) ──────────
const rid = (kind: string, n: number) => `${kind.repeat(8)}-0000-4000-8000-${String(n).padStart(12, '0')}`
export const LP = 'f59c5520-5f46-4d2c-b2c4-822eabf53419'
export const RG = { HT: rid('1', 1), ME: rid('1', 2), LIVE: rid('1', 3), SINGLE: rid('1', 4), COMP: rid('1', 5), DEMO: rid('1', 6), BROADCAST: rid('1', 7), AH: rid('1', 8) }
export const REC = {
  OSC: rid('2', 1), CRAWL: rid('2', 2), ITE: rid('2', 3), SIB: rid('2', 4), NUMB: rid('2', 5), FAINT: rid('2', 6), CRAWL_LIVE: rid('2', 7), NUMB_LIVE: rid('2', 8),
  NUMB_SINGLE: rid('2', 9), NUMB_REMIX: rid('2', 10), NUMB_COMP: rid('2', 11), ITE_COMP: rid('2', 12), PTS: rid('2', 13), LOST: rid('2', 14)
}
export const anId = rid

const lbPost = (what: string) => (req: HttpRequest) => req.method === 'POST' && req.url.endsWith(`/popularity/${what}`)

/**
 * The Linkin Park artist page as MusicBrainz / ListenBrainz answer it: two album-list pages of 4 and 2
 * release groups, and three release pages of 3, 3 and 2.
 */
export function linkinParkRoutes(): Route[] {
  return [
    { match: `/artist/${LP}?fmt=json&inc=url-rels`, body: json('artist-linkin-park.json') },
    { match: `/release-group?fmt=json&limit=100&offset=0&artist=${LP}`, body: json('artist-release-groups-1.json') },
    { match: `/release-group?fmt=json&limit=100&offset=4&artist=${LP}`, body: json('artist-release-groups-2.json') },
    { match: `/release?fmt=json&limit=100&offset=0&artist=${LP}`, body: json('artist-releases-1.json') },
    { match: `/release?fmt=json&limit=100&offset=3&artist=${LP}`, body: json('artist-releases-2.json') },
    { match: `/release?fmt=json&limit=100&offset=6&artist=${LP}`, body: json('artist-releases-3.json') },
    { match: `/popularity/top-recordings-for-artist/${LP}`, body: json('lb-top-recordings-linkin-park.json') },
    { match: lbPost('release-group'), body: json('lb-release-group-popularity-linkin-park.json') }
  ]
}
export { lbPost }
