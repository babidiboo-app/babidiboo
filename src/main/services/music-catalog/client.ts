// How the music catalog talks to the outside: cache first, then the shared PoliteClient (honest
// User-Agent, one request at a time per host), spaced by the pacer.
// Only 200 and a definite 404 count as answers; they are cached for a day. Anything else is an error.
// MusicBrainz busy (429/503) is waited out here, patiently, without holding the host's queue: the
// request goes back in line behind a hold on the host, so a page the user left can drop out of line.
import { AppError, isAppError } from '@shared/errors'
import type { HttpResponse, PoliteClient } from '../../http/polite'
import { parseRetryAfter } from '../../http/polite'
import type { HttpCache } from './cache'
import { MB } from './musicbrainz'
import type { Pacer, Rank } from './pacer'

export interface FetchInit {
  method?: 'GET' | 'POST'
  body?: string
  /** Cache key when the URL holds a secret (an API key). */
  cacheKey?: string
  /**
   * Goes ahead of lower-priority requests still waiting for the same host. Default 0. A Rank moves
   * the request while it waits, when its owner changes it (the tab on screen changed).
   */
  priority?: number | Rank
  /** The page that asked was left: drop the request, waiting or under way (AppError 'CANCELLED'). */
  signal?: AbortSignal
  /** Who asked ("page 3", "picture"), in the BABIDIBOO_MUSIC_TRACE line only. */
  traceTag?: string
}

export interface Answer {
  status: 200 | 404
  type: string
  body: Uint8Array
  /** Served from disk: no request was made. */
  cached: boolean
}

export interface MusicHttp {
  get(url: string, init?: FetchInit): Promise<Answer>
  /** The parsed JSON body, or null for 404. */
  json<T>(url: string, init?: FetchInit): Promise<T | null>
  /** Like json(), and also says whether it came from the cache. */
  jsonWithSource<T>(url: string, init?: FetchInit): Promise<{ data: T | null; cached: boolean }>
}

export interface MusicHttpDeps {
  http: PoliteClient
  cache: HttpCache
  pacer: Pacer
  now: () => number
  /** MusicBrainz said busy and a request will be asked again (true), or it answers again (false). */
  onBusy?: (busy: boolean) => void
  /** 0–1, spreads the asks after a shared busy window (tests pass a fixed one). */
  random?: () => number
}

/** Longest one request may take; MusicBrainz's heaviest pages answer well within it. */
export const REQUEST_TIMEOUT_MS = 60_000

/** The host whose busy answers are waited out: everything on a music page depends on it. */
export const PATIENT_HOST = new URL(MB).host
/**
 * Pause before asking MusicBrainz again after its n-th busy answer in a row (the last one repeats).
 * Longer each time. Its busy answers say "Retry-After: 0"; from a shared address (a VPN exit) they
 * come from other people's traffic, about one request in seven, so the first pause is short.
 */
export const BUSY_WAITS_MS = [1000, 2000, 4000, 8000, 15_000, 30_000]
/**
 * MusicBrainz's busy answers mostly come from limits shared by everyone's traffic: the global one
 * ("X-RateLimit-Zone: global") and, when its search servers are overloaded, the search one
 * ("X-RateLimit-Zone: search", "X-RateLimit-Who: search-shed"). They are refused for a few seconds,
 * then let through again (at "X-RateLimit-Reset", in epoch seconds, when the answer names it).
 * Measured from two addresses at once (Oct 2026): the same seconds refused on both, 1 in 4 requests at
 * a third of our rate, whatever the User-Agent. So the ask waits for the window's end, a little longer
 * each time it is refused again (BUSY_WAITS_MS, when longer), never more than GLOBAL_WAIT_MS.max: past
 * that the window is not worth waiting out.
 * On top, a random extra of up to half the wait. Asks at a fixed rhythm fall into the same refused part
 * of MusicBrainz's cycle again and again (Dec 2026, an overloaded evening: one ask every 10 s exactly was
 * refused 4 times in a row, then let through 3 times, and so on; asks 5–15 s apart at random got 7 in 10
 * through), and all clients asking at the same instant would fill the window at once.
 */
export const GLOBAL_WAIT_MS = { min: 1000, max: 10_000 }
const SHARED_ZONES: Record<string, true> = { global: true, search: true }
/** Total pause for one request before the page shows "busy, try again". */
export const BUSY_PATIENCE_MS = 5 * 60_000

/**
 * Until the end of MusicBrainz's shared busy window and at least `floor`, plus `jitter` (0–1) of half
 * that, or null when the answer is about our own rate.
 */
function sharedWindowWait(headers: Record<string, string>, now: number, floor: number, jitter: number): number | null {
  if (SHARED_ZONES[headers['x-ratelimit-zone'] ?? ''] !== true) return null
  const reset = Number(headers['x-ratelimit-reset']) * 1000
  const until = Number.isFinite(reset) ? reset - now : 0
  const wait = Math.min(GLOBAL_WAIT_MS.max, Math.max(GLOBAL_WAIT_MS.min, floor, until))
  return wait + Math.round((jitter * wait) / 2)
}

/** BABIDIBOO_MUSIC_TRACE=1: one log line per outside request and per page opened (the e2e runs measure with them). */
export const TRACE = process.env.BABIDIBOO_MUSIC_TRACE === '1'
/** Host, path and query, without the user's own key. */
const traceName = (url: string): string => decodeURIComponent(url.replace(/^https:\/\//, '').replace(/([?&]api_key=)[^&]*/, '$1…'))

export function createMusicHttp({ http, cache, pacer, now, onBusy, random = Math.random }: MusicHttpDeps): MusicHttp {
  const inflight = new Map<string, { answer: Promise<Answer>; joined: Rank }>()
  let busy = false

  async function fetchOnce(url: string, init: FetchInit, rank: Rank): Promise<Answer> {
    const host = new URL(url).host
    const patient = host === PATIENT_HOST
    let waited = 0
    // Busy answers in a row.
    let strikes = 0
    for (;;) {
      const asked = now()
      let started = asked
      let pause = 0
      const res: HttpResponse = await pacer.run(
        host,
        async () => {
          started = now()
          const response = await http.request({
            url,
            method: init.method ?? 'GET',
            headers: { accept: 'application/json, image/*', ...(init.body ? { 'content-type': 'application/json' } : {}) },
            body: init.body,
            // A connection that stalls (a VPN dropping it) must end, or the page would load forever.
            timeoutMs: REQUEST_TIMEOUT_MS,
            retryBusy: !patient,
            // Leaving the page also ends a request already under way: a slow one (an artist's
            // releases with their track lists take 4-12 s) would hold the host for the next page.
            signal: init.signal
          })
          // ListenBrainz says how many calls remain in the window.
          if (response.headers['x-ratelimit-remaining'] === '0') {
            const resetIn = Number(response.headers['x-ratelimit-reset-in'])
            if (Number.isFinite(resetIn)) pacer.holdUntil(host, now() + (resetIn + 1) * 1000)
          }
          if (response.status === 429 || response.status === 503) {
            // Nothing else goes to this host before the pause is over, this request included.
            const hinted = parseRetryAfter(response.headers['retry-after'], now()) ?? 0
            const step = BUSY_WAITS_MS[Math.min(strikes++, BUSY_WAITS_MS.length - 1)]!
            const shared = patient ? sharedWindowWait(response.headers, now(), step, random()) : null
            pause = Math.max(hinted, shared ?? step)
            pacer.holdUntil(host, now() + pause)
          }
          return response
        },
        rank,
        init.signal
      )
      if (TRACE) console.log(`[music] trace ${init.method ?? 'GET'} ${traceName(url)} ${res.status} queued ${started - asked} ms, took ${now() - started} ms, priority ${rank.priority}, for ${init.traceTag ?? '?'}${pause ? `, busy ${res.headers['x-ratelimit-zone'] ?? '-'} zone, pause ${pause} ms` : ''}`)
      if (pause === 0) {
        if (patient && busy) {
          busy = false
          onBusy?.(false)
        }
        if (res.status !== 200 && res.status !== 404) throw new AppError('NETWORK', `HTTP ${res.status} from ${host}`)
        return { status: res.status, type: res.headers['content-type'] ?? '', body: res.body, cached: false }
      }
      waited += pause
      if (waited > BUSY_PATIENCE_MS) throw new AppError('SERVICE_BUSY', `${host} is busy (HTTP ${res.status})`)
      console.warn(`[music] ${host} answered ${res.status}; asking again in ${Math.round(pause / 1000)} s`)
      busy = true
      onBusy?.(true)
    }
  }

  function get(url: string, init: FetchInit = {}): Promise<Answer> {
    const key = init.cacheKey ?? `${init.method ?? 'GET'} ${url} ${init.body ?? ''}`
    const hit = cache.get(key)
    if (hit) return Promise.resolve({ status: hit.status as 200 | 404, type: hit.type, body: hit.body, cached: true })
    const running = inflight.get(key)
    if (running) {
      // Whoever joins keeps their own place in line: a page asking what a picture asked first does
      // not wait at the picture's rank.
      running.joined.priority = Math.max(running.joined.priority, typeof init.priority === 'object' ? init.priority.priority : (init.priority ?? 0))
      // Joined a request another page asked for and then left: ask again on our own behalf.
      return running.answer.catch((error: unknown) => (isAppError(error) && error.code === 'CANCELLED' && !init.signal?.aborted ? get(url, init) : Promise.reject(error)))
    }
    // The asker's place in line (a Rank it may move while the request waits), or higher once someone joins.
    const joined: Rank = { priority: -Infinity }
    const own: Rank = typeof init.priority === 'object' ? init.priority : { priority: init.priority ?? 0 }
    const rank: Rank = {
      get priority() {
        return Math.max(own.priority, joined.priority)
      }
    }
    const p = fetchOnce(url, init, rank)
      .then((answer) => {
        // A web page where JSON was due (a "verifying your browser" check) must not stick for a day.
        if (!answer.type.startsWith('text/html')) cache.put(key, answer)
        return answer
      })
      .finally(() => inflight.delete(key))
    inflight.set(key, { answer: p, joined })
    return p
  }

  async function jsonWithSource<T>(url: string, init?: FetchInit) {
    const answer = await get(url, init)
    if (answer.status === 404) return { data: null, cached: answer.cached }
    try {
      return { data: JSON.parse(new TextDecoder().decode(answer.body)) as T, cached: answer.cached }
    } catch (error) {
      throw new AppError('NETWORK', `Unreadable answer from ${new URL(url).host}`, { cause: error })
    }
  }

  return {
    get,
    jsonWithSource,
    async json<T>(url: string, init?: FetchInit) {
      return (await jsonWithSource<T>(url, init)).data
    }
  }
}

/**
 * The same client with every request at `priority` (what a user is waiting on outranks background
 * loading) and dropped when `signal` aborts (the user left the page).
 */
export function withInit(http: MusicHttp, { priority, signal, traceTag }: Pick<FetchInit, 'priority' | 'signal' | 'traceTag'>): MusicHttp {
  const ranked = (init?: FetchInit): FetchInit => ({ priority, signal, traceTag, ...init })
  return {
    get: (url, init) => http.get(url, ranked(init)),
    json: (url, init) => http.json(url, ranked(init)),
    jsonWithSource: (url, init) => http.jsonWithSource(url, ranked(init))
  }
}
