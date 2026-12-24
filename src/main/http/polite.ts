// Every call to an outside service goes through a PoliteClient:
// - honest User-Agent on every request,
// - one request at a time per host (queued, never parallel),
// - optional minimum spacing per host (YouTube Music ~6 s, SPEC L282),
// - on 429/503: wait (Retry-After when given, else exponential) and retry, then give up with
//   AppError('SERVICE_BUSY'),
// - on a connection that failed (network blip, private DNS unreachable): try again a couple of
//   times, a request that may already have reached the service only when it is safe to send twice,
// - network failures that remain become AppError('NETWORK').
// Services receive a PoliteClient in their deps; tests build one over a replay transport
// (test/helpers/http.ts), so no test ever reaches the network.
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import { version } from '../../../package.json'

/** Names the app and its version, nothing else: no address, nothing that points at who made the build. */
export const USER_AGENT = `babidiboo/${version}`

export interface HttpRequest {
  url: string
  method?: 'GET' | 'POST' | 'PUT' | 'DELETE' | 'HEAD'
  headers?: Record<string, string>
  body?: string | Uint8Array
  /** Give up on this one request after this long (the whole exchange, headers and body). No limit when absent. */
  timeoutMs?: number
  /** false: a 429/503 comes back as the answer, for a caller that waits its own way. Default true. */
  retryBusy?: boolean
  /**
   * Safe to send twice: a connection dropped after the request went out is tried again. Default
   * true for GET, HEAD, PUT and DELETE, false for POST. A connection that never opened is always tried again.
   */
  idempotent?: boolean
  /** 'manual': a redirect comes back as the answer (its 3xx), for a request whose headers or body only that host may see. Followed when absent. */
  redirect?: 'manual'
  /** Aborting drops the request, even one already under way: it ends with AppError('CANCELLED'). */
  signal?: AbortSignal
}

export interface HttpResponse {
  status: number
  /** Lower-cased header names. */
  headers: Record<string, string>
  body: Uint8Array
}

/** Sends exactly one request. No retries, no queueing: that is the client's job. */
export type Transport = (request: HttpRequest) => Promise<HttpResponse>

export const fetchTransport: Transport = async (request) => {
  const res = await fetch(request.url, {
    method: request.method ?? 'GET',
    headers: request.headers,
    body: request.body as RequestInit['body'],
    redirect: request.redirect ?? 'follow',
    signal: AbortSignal.any([...(request.timeoutMs === undefined ? [] : [AbortSignal.timeout(request.timeoutMs)]), ...(request.signal ? [request.signal] : [])])
  })
  const headers: Record<string, string> = {}
  res.headers.forEach((value, key) => {
    headers[key] = value
  })
  return { status: res.status, headers, body: new Uint8Array(await res.arrayBuffer()) }
}

export interface PoliteOptions {
  transport: Transport
  /** Retries after a 429/503 before giving up. Default 4. */
  maxRetries?: number
  /** First backoff when no Retry-After is sent; doubles each retry. Default 2000 ms. */
  baseDelayMs?: number
  /** Longest single wait, also caps Retry-After. Default 5 minutes. */
  maxDelayMs?: number
  /** Retries after a failed connection (a network blip, CONNECT_FAILURES) before giving up. Default 2. */
  networkRetries?: number
  /** First wait after a failed connection; triples each retry. Default 1000 ms (1 s, then 3 s). */
  networkDelayMs?: number
  /** Minimum gap between the start of two requests to the same host. */
  minIntervalMs?: Record<string, number>
  /** Injected in tests. */
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

export interface PoliteClient {
  request(request: HttpRequest): Promise<HttpResponse>
  /** request() that requires a 2xx answer and parses JSON. Other statuses → AppError. */
  json<T>(request: HttpRequest): Promise<T>
  text(request: HttpRequest): Promise<string>
}

/** Seconds or HTTP date → milliseconds to wait, or null when absent/unparseable. */
export function parseRetryAfter(value: string | undefined, now: number): number | null {
  if (!value) return null
  if (/^\d+$/.test(value.trim())) return Number(value.trim()) * 1000
  const at = Date.parse(value)
  return Number.isNaN(at) ? null : Math.max(0, at - now)
}

/**
 * Network error codes a retry is worth it for. `notSent`: failed before the request left the computer,
 * so any method may go again. `dropped`: the connection broke once open and the service may have the
 * request, so only a request safe to send twice goes again. "No such name" (ENOTFOUND) is an answer, never retried.
 */
const CONNECT_FAILURES: Record<string, 'notSent' | 'dropped'> = {
  EPRIVATEDNS: 'notSent',
  EAI_AGAIN: 'notSent',
  ECONNREFUSED: 'notSent',
  ENETUNREACH: 'notSent',
  EHOSTUNREACH: 'notSent',
  ENETDOWN: 'notSent',
  UND_ERR_CONNECT_TIMEOUT: 'notSent',
  ECONNRESET: 'dropped',
  ETIMEDOUT: 'dropped',
  EPIPE: 'dropped',
  ECONNABORTED: 'dropped',
  UND_ERR_SOCKET: 'dropped'
}

/** The error codes along an error's cause chain, outermost first (fetch wraps the socket's error in "fetch failed"). */
export function causeCodes(error: unknown): string[] {
  const codes: string[] = []
  for (let e = error, depth = 0; e instanceof Error && depth < 6; e = e.cause, depth++) {
    const code = (e as NodeJS.ErrnoException).code
    if (typeof code === 'string') codes.push(code)
  }
  return codes
}

/** The code that makes this failed request worth sending again, or undefined. */
function retryableCode(error: unknown, idempotent: boolean): string | undefined {
  return causeCodes(error).find((code) => CONNECT_FAILURES[code] === 'notSent' || (idempotent && CONNECT_FAILURES[code] === 'dropped'))
}

export function createPoliteClient(options: PoliteOptions): PoliteClient {
  const {
    transport,
    maxRetries = 4,
    baseDelayMs = 2000,
    maxDelayMs = 300_000,
    networkRetries = 2,
    networkDelayMs = 1000,
    minIntervalMs = {},
    sleep = delay,
    now = Date.now
  } = options
  // Per host: tail of the queue and the start time of the last request.
  const tails = new Map<string, Promise<unknown>>()
  const lastStart = new Map<string, number>()

  async function send(request: HttpRequest, host: string): Promise<HttpResponse> {
    const idempotent = request.idempotent ?? (request.method ?? 'GET') !== 'POST'
    let networkAttempt = 0
    for (let attempt = 0; ; ) {
      const gap = minIntervalMs[host]
      const last = lastStart.get(host)
      if (gap !== undefined && last !== undefined) {
        const wait = last + gap - now()
        if (wait > 0) await sleep(wait)
      }
      if (request.signal?.aborted) throw new AppError('CANCELLED', `No longer needed: ${host}`)
      lastStart.set(host, now())
      let response: HttpResponse
      try {
        response = await transport({ ...request, headers: { ...request.headers, 'user-agent': USER_AGENT } })
      } catch (error) {
        if (request.signal?.aborted) throw new AppError('CANCELLED', `No longer needed: ${host}`, { cause: error })
        const code = retryableCode(error, idempotent)
        if (code === undefined || networkAttempt >= networkRetries) throw new AppError('NETWORK', `Could not reach ${host}`, { cause: error })
        const wait = networkDelayMs * 3 ** networkAttempt
        networkAttempt++
        console.warn(`[http] could not reach ${host} (${code}); retry ${networkAttempt}/${networkRetries} in ${wait / 1000} s`)
        await sleep(wait)
        continue
      }
      if ((response.status !== 429 && response.status !== 503) || request.retryBusy === false) return response
      if (attempt >= maxRetries) throw new AppError('SERVICE_BUSY', `${host} is busy (HTTP ${response.status})`)
      attempt++
      const hinted = parseRetryAfter(response.headers['retry-after'], now())
      // A hint is a floor, never a shortcut: MusicBrainz sends "Retry-After: 0" with its 503s, and
      // taking it literally spent every retry within a second, then failed the page.
      const wait = Math.min(Math.max(hinted ?? 0, baseDelayMs * 2 ** (attempt - 1)), maxDelayMs)
      // In the log, so a slow page or a later "busy" has its reason next to it.
      console.warn(`[http] ${host} answered ${response.status}; retry ${attempt}/${maxRetries} in ${Math.round(wait / 1000)} s`)
      await sleep(wait)
    }
  }

  function request(request: HttpRequest): Promise<HttpResponse> {
    const host = new URL(request.url).host
    const run = (tails.get(host) ?? Promise.resolve()).then(() => send(request, host))
    const tail = run.catch(() => undefined)
    tails.set(host, tail)
    void tail.then(() => {
      if (tails.get(host) === tail) tails.delete(host)
    })
    return run
  }

  async function ok(req: HttpRequest): Promise<string> {
    const res = await request(req)
    if (res.status === 404) throw new AppError('NOT_FOUND', `Not found: ${req.url}`)
    if (res.status < 200 || res.status >= 300) throw new AppError('NETWORK', `HTTP ${res.status} from ${new URL(req.url).host}`)
    return new TextDecoder().decode(res.body)
  }

  return {
    request,
    text: ok,
    async json<T>(req: HttpRequest) {
      const text = await ok({ ...req, headers: { accept: 'application/json', ...req.headers } })
      try {
        return JSON.parse(text) as T
      } catch (error) {
        throw new AppError('NETWORK', `Unreadable answer from ${new URL(req.url).host}`, { cause: error })
      }
    }
  }
}
