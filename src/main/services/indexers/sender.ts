// Sends one request to a site: paces it to the definition's request delay, goes through the
// human-check window when Cloudflare asks, and turns a bad answer into an AppError.
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import type { HttpRequest, HttpResponse, PoliteClient, Transport } from '../../http/polite'
import { isCloudflareChallenge, type Clearance, type CloudflareSolver } from '../cloudflare'

/**
 * The polite client stamps its own User-Agent on every request. A Cloudflare cookie only works
 * with the User-Agent of the window that earned it, so those requests carry it in this header and
 * browserIdentityTransport moves it into place after the stamping.
 */
export const BROWSER_UA_HEADER = 'x-babidiboo-browser-user-agent'

export function browserIdentityTransport(inner: Transport): Transport {
  return (request) => {
    const { [BROWSER_UA_HEADER]: userAgent, ...headers } = request.headers ?? {}
    return inner({ ...request, headers: userAgent ? { ...headers, 'user-agent': userAgent } : headers })
  }
}

/** The search ran out of time (SPEC: a search answers with whatever sites answered by then). */
export class DeadlineError extends AppError {
  constructor() {
    super('NETWORK', 'Ran out of time waiting for the site')
    this.name = 'DeadlineError'
  }
}

/** `work`'s answer, or a DeadlineError the moment `signal` fires. `work` itself is left to finish on its own. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
  if (!signal) return work
  if (signal.aborted) {
    work.catch(() => undefined)
    return Promise.reject(new DeadlineError())
  }
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new DeadlineError())
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}

/**
 * A request marked `probe` met a Cloudflare check. A probe never opens the check window (it is
 * only a trial of another address, and a person must not be asked for that): it just reports it.
 */
export class ChallengedError extends AppError {
  constructor(readonly site: string) {
    super('FORBIDDEN', `${site} asks for a Cloudflare check`)
    this.name = 'ChallengedError'
  }
}

export interface SendTarget {
  /** Shown to the person if a check is needed. */
  name: string
  /** Definition requestDelay: seconds between two requests to the same host. */
  delaySeconds?: number
  encoding?: string
  /** A trial of an address: a Cloudflare check ends it with a ChallengedError instead of asking a person. */
  probe?: boolean
  /**
   * Called when the request goes through the check window (the site answered with a check page, now or
   * before): the site has answered, and the time its window takes is not the site being slow.
   */
  onCheck?: () => void
}

export interface SentResponse {
  status: number
  headers: Record<string, string>
  text: string
  /** How long the answering request took, ms (waiting for the pause between requests and for a person's check excluded). */
  ms: number
  /** The site is behind a Cloudflare check (this request or an earlier one to the host met it). */
  challenged: boolean
}

export interface Sender {
  /**
   * Resolves with the answer when it is 2xx; anything else rejects with an AppError. Once `signal`
   * fires it rejects with a DeadlineError and starts no further request; one already on the wire
   * is left to finish.
   */
  send(target: SendTarget, request: HttpRequest, signal?: AbortSignal): Promise<SentResponse>
}

export interface SenderDeps {
  http: PoliteClient
  /** Polite client whose transport is a browserIdentityTransport. */
  browserHttp: PoliteClient
  cloudflare: CloudflareSolver
  sleep?: (ms: number) => Promise<void>
  now?: () => number
}

function decode(bytes: Uint8Array, encoding: string | undefined): string {
  try {
    return new TextDecoder(encoding ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

export function createSender({ http, browserHttp, cloudflare, sleep = delay, now = Date.now }: SenderDeps): Sender {
  // Hosts that asked for a check: later requests go straight through the window's cookies.
  const checked = new Set<string>()
  // Clearances (by cookie) a site has let through at least once.
  const accepted = new Set<string>()
  const lastStart = new Map<string, number>()

  return {
    async send(target, request, signal) {
      const host = new URL(request.url).host
      const gap = (target.delaySeconds ?? 0) * 1000
      const last = lastStart.get(host)
      if (gap > 0 && last !== undefined && last + gap > now()) await abortable(sleep(last + gap - now()), signal)
      if (signal?.aborted) throw new DeadlineError()
      lastStart.set(host, now())

      let ms = 0
      const timed = async <T>(work: Promise<T>): Promise<T> => {
        const began = now()
        const result = await work
        ms = now() - began
        return result
      }
      // The clearance the last request through the window carried.
      const sent: { clearance?: Clearance } = {}
      const throughWindow = async (): Promise<HttpResponse> => {
        target.onCheck?.()
        const clearance = await abortable(cloudflare.clearance(request.url, target.name), signal)
        sent.clearance = clearance
        const cookie = [request.headers?.cookie, clearance.cookies].filter(Boolean).join('; ')
        return timed(abortable(browserHttp.request({ ...request, headers: { ...request.headers, cookie, [BROWSER_UA_HEADER]: clearance.userAgent } }), signal))
      }
      const refused = (): void => {
        if (sent.clearance) cloudflare.refused(request.url, target.name, accepted.has(sent.clearance.cookies))
      }
      const usedWindow = checked.has(host)
      let res = usedWindow ? await throughWindow() : await timed(abortable(http.request(request), signal))
      let text = decode(res.body, target.encoding)
      if (isCloudflareChallenge(res.status, res.headers, text)) {
        if (target.probe && !usedWindow) throw new ChallengedError(target.name)
        refused()
        checked.add(host)
        res = await throughWindow()
        text = decode(res.body, target.encoding)
        if (isCloudflareChallenge(res.status, res.headers, text)) {
          refused()
          throw new AppError('FORBIDDEN', `${target.name} still blocks us after the check`)
        }
      }
      if (sent.clearance) accepted.add(sent.clearance.cookies)
      if (res.status < 200 || res.status >= 300) throw new AppError('NETWORK', `HTTP ${res.status} from ${host}`)
      return { status: res.status, headers: res.headers, text, ms, challenged: checked.has(host) }
    }
  }
}
