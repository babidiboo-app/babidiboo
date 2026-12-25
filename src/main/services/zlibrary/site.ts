// Asking the site's own app interface, wherever it answers: the web address first, then its onion
// address through the app's Tor (the web address is blocked in several countries).
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import { causeCodes, createPoliteClient, type HttpRequest, type HttpResponse, type PoliteClient } from '../../http/polite'
import { SOCKS_REFUSED, socksTransport } from '../../http/socks'
import type { Tor, TorLease } from '../builds/tor'

export const WEB_URL = 'https://z-lib.gd'
export const ONION_URL = 'http://bookszlibb74ugqojhzhg2a63w5i2atv5bqarulgczawnbmsb6s6qead.onion'

const WEB_TIMEOUT_MS = 20_000
const TOR_TIMEOUT_MS = 120_000
/** Just after Tor starts, the onion address can refuse a few connections before it opens one. */
const ONION_TRIES = 4
const ONION_RETRY_MS = 5_000
/** After the web address was out of reach (not merely busy) and the onion one answered, the onion one is asked first for this long. */
const WEB_REST_MS = 10 * 60_000

/** What the site gives back for a login; the password itself is never kept. */
export interface Session {
  email: string
  userId: string
  userKey: string
}

export interface SiteRequest {
  path: string
  /** Sent as a form (POST); absent = GET. */
  form?: [string, string][]
  session?: Session
  signal?: AbortSignal
}

export interface SiteAnswer {
  status: number
  body: Record<string, unknown>
}

export interface Site {
  /** The site's answer, also when it says no. Rejects with AppError NETWORK / SERVICE_BUSY when no address answered, CANCELLED when aborted. */
  call(request: SiteRequest): Promise<SiteAnswer>
  /** The web address was out of reach a moment ago while the onion one answered: blocked from here. */
  webBlocked(): boolean
}

export interface SiteOptions {
  http: PoliteClient
  tor: Tor | null
  torHttp?: (socks: string) => PoliteClient
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

/** `work`, or a rejection as soon as the signal aborts; the work itself may still be going on. */
export function untilAborted<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  const { promise, resolve, reject } = Promise.withResolvers<T>()
  const stop = (): void => reject(new AppError('CANCELLED', 'No longer needed: Z-Library'))
  if (signal.aborted) stop()
  else signal.addEventListener('abort', stop, { once: true })
  work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  return promise
}

export const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)

function readAnswer(response: HttpResponse): SiteAnswer {
  // A server error is the site's own trouble of the moment: it was reached, so it is not blocked.
  if (response.status === 429 || response.status >= 500) throw new AppError('SERVICE_BUSY', `Z-Library is busy (HTTP ${response.status})`)
  let body: unknown = null
  try {
    body = JSON.parse(new TextDecoder().decode(response.body))
  } catch {
    // Not the site's app interface (a block page, a check page): handled just below.
  }
  if (!isRecord(body) || !('success' in body)) throw new AppError('NETWORK', `Unreadable answer from Z-Library (HTTP ${response.status})`)
  return { status: response.status, body }
}

export function createSite(options: SiteOptions): Site {
  const { http, tor } = options
  const torHttp = options.torHttp ?? ((socks: string) => createPoliteClient({ transport: socksTransport(socks) }))
  const sleep = options.sleep ?? ((ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal }))
  const now = options.now ?? Date.now
  let webRestsUntil = 0

  async function ask(client: PoliteClient, base: string, timeoutMs: number, retryBusy: boolean, request: SiteRequest): Promise<SiteAnswer> {
    const { path, form, session, signal } = request
    const sent: HttpRequest = {
      url: base + path,
      method: form ? 'POST' : 'GET',
      headers: {
        accept: 'application/json',
        // Without it the site answers "Access denied".
        source: 'android',
        ...(form && { 'content-type': 'application/x-www-form-urlencoded' }),
        ...(session && { cookie: `remix_userid=${encodeURIComponent(session.userId)}; remix_userkey=${encodeURIComponent(session.userKey)}` })
      },
      body: form && new URLSearchParams(form).toString(),
      timeoutMs,
      retryBusy,
      // The login and the session are for this host alone.
      redirect: 'manual',
      signal
    }
    return readAnswer(await untilAborted(client.request(sent), signal))
  }

  async function overTor(from: Tor, retryBusy: boolean, request: SiteRequest): Promise<SiteAnswer> {
    const starting = from.acquire()
    let lease: TorLease
    try {
      lease = await untilAborted(starting, request.signal)
    } catch (error) {
      // Given up on while Tor was still starting: its lease comes later and must not keep it running.
      starting.then((late) => late.release(), () => {})
      if (error instanceof AppError) throw error
      throw new AppError('NETWORK', 'Tor did not start', { cause: error })
    }
    try {
      const client = torHttp(lease.socks)
      for (let attempt = 1; ; attempt++) {
        try {
          return await ask(client, ONION_URL, TOR_TIMEOUT_MS, retryBusy, request)
        } catch (error) {
          // Only a refusal by Tor itself is asked again: nothing was sent, so not even a login goes out twice.
          if (attempt >= ONION_TRIES || !causeCodes(error).includes(SOCKS_REFUSED)) throw error
          await untilAborted(sleep(ONION_RETRY_MS, request.signal), request.signal)
        }
      }
    } finally {
      lease.release()
    }
  }

  return {
    webBlocked: () => now() < webRestsUntil,

    async call(request) {
      const web = (last: boolean): Promise<SiteAnswer> => ask(http, WEB_URL, WEB_TIMEOUT_MS, last, request)
      if (!tor) return web(true)
      const onionFirst = now() < webRestsUntil
      try {
        return onionFirst ? await overTor(tor, false, request) : await web(false)
      } catch (first) {
        if (request.signal?.aborted) throw first
        console.warn(`[zlibrary] the ${onionFirst ? 'onion' : 'web'} address did not answer (${first instanceof Error ? first.message : String(first)}); trying the other one`)
        try {
          const answer = onionFirst ? await web(true) : await overTor(tor, true, request)
          const busy = first instanceof AppError && first.code === 'SERVICE_BUSY'
          webRestsUntil = onionFirst || busy ? 0 : now() + WEB_REST_MS
          return answer
        } catch (second) {
          // "Busy" says more than "unreachable": the site is there and wants a pause.
          throw !request.signal?.aborted && first instanceof AppError && first.code === 'SERVICE_BUSY' ? first : second
        }
      }
    }
  }
}
