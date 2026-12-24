// Fixed spacing between requests to the same outside service, on top of the PoliteClient's
// one-at-a-time rule. MusicBrainz publishes about 1 request a second per address; we leave one second
// between the end of a request and the start of the next, so the real rate stays under it. The clock
// is injected so tests run without waiting.
import { AppError, isAppError } from '@shared/errors'

/** Minimum gap between the end of one request and the start of the next, per host. */
export const HOST_SPACING_MS: Record<string, number> = {
  'musicbrainz.org': 1000,
  'api.listenbrainz.org': 1000,
  'labs.api.listenbrainz.org': 1000,
  // Cover Art Archive publishes no number; covers are only asked for on demand.
  'coverartarchive.org': 2000,
  // TheAudioDB's free key allows 30 requests a minute.
  'www.theaudiodb.com': 2000,
  'webservice.fanart.tv': 1000
}
export const DEFAULT_SPACING_MS = 1000
/** After the service refused us (busy), spacing doubles for this long. */
export const SLOW_FOR_MS = 120_000

export interface Pacer {
  /**
   * Runs `job` once this host's spacing allows, one job at a time per host. Jobs wait in call order,
   * except that a higher `priority` goes ahead of everything waiting with a lower one (a search the
   * user is waiting for must not sit behind the long background loading of an artist page).
   * `priority` may be a Rank: raising it while the job waits moves the job up the line (a page that
   * joins a picture's request must not wait at the picture's rank).
   * When `signal` aborts before the job started, the job leaves the queue and the promise rejects
   * with AppError('CANCELLED'); a job already running finishes.
   */
  run<T>(host: string, job: () => Promise<T>, priority?: number | Rank, signal?: AbortSignal): Promise<T>
  /** The service asked us to wait (rate-limit headers): nothing starts before `time`. */
  holdUntil(host: string, time: number): void
  pending(host: string): number
}

export interface PacerOptions {
  now: () => number
  sleep: (ms: number) => Promise<void>
  spacingMs?: (host: string) => number
}

/** A waiting job's priority, which its owner may raise while it waits. */
export interface Rank {
  priority: number
}

interface Waiting {
  rank: Rank
  start: () => Promise<void>
}

interface HostState {
  queue: Waiting[]
  draining: boolean
  nextAt: number
  slowUntil: number
  pending: number
}

export function createPacer(options: PacerOptions): Pacer {
  const { now, sleep, spacingMs = (host) => HOST_SPACING_MS[host] ?? DEFAULT_SPACING_MS } = options
  const hosts = new Map<string, HostState>()
  const state = (host: string): HostState => {
    let s = hosts.get(host)
    if (!s) {
      s = { queue: [], draining: false, nextAt: 0, slowUntil: 0, pending: 0 }
      hosts.set(host, s)
    }
    return s
  }

  async function drain(s: HostState): Promise<void> {
    s.draining = true
    while (s.queue.length > 0) {
      // A hold can grow while we sleep (the service said "busy"): look again after each sleep.
      for (let wait = s.nextAt - now(); wait > 0; wait = s.nextAt - now()) await sleep(wait)
      // Everything waiting may have been cancelled meanwhile. The highest priority goes first, then call order.
      let at = -1
      for (let i = 0; i < s.queue.length; i++) if (at < 0 || s.queue[i]!.rank.priority > s.queue[at]!.rank.priority) at = i
      if (at < 0) continue
      const [next] = s.queue.splice(at, 1)
      await next!.start()
    }
    s.draining = false
  }

  const cancelled = (): AppError => new AppError('CANCELLED', 'No longer needed: the page that asked was left')

  return {
    run<T>(host: string, job: () => Promise<T>, priority: number | Rank = 0, signal?: AbortSignal): Promise<T> {
      if (signal?.aborted) return Promise.reject(cancelled())
      const s = state(host)
      s.pending++
      const { promise, resolve, reject } = Promise.withResolvers<T>()
      const leave = (): void => {
        const at = s.queue.indexOf(waiting)
        if (at < 0) return
        s.queue.splice(at, 1)
        s.pending--
        reject(cancelled())
      }
      const start = async (): Promise<void> => {
        signal?.removeEventListener('abort', leave)
        try {
          resolve(await job())
        } catch (error) {
          if (isAppError(error) && error.code === 'SERVICE_BUSY') s.slowUntil = now() + SLOW_FOR_MS
          reject(error)
        } finally {
          const gap = spacingMs(host) * (now() < s.slowUntil ? 2 : 1)
          s.nextAt = Math.max(s.nextAt, now() + gap)
          s.pending--
        }
      }
      const waiting: Waiting = { rank: typeof priority === 'number' ? { priority } : priority, start }
      signal?.addEventListener('abort', leave, { once: true })
      s.queue.push(waiting)
      if (!s.draining) void drain(s)
      return promise
    },
    holdUntil(host, time) {
      const s = state(host)
      s.nextAt = Math.max(s.nextAt, time)
    },
    pending: (host) => hosts.get(host)?.pending ?? 0
  }
}
