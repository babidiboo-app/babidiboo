// "I am human" checks (slice: indexers). A hidden browser window loads the site; most checks pass
// by themselves. When one needs a tick, the site's page is shown to the person in a box inside the
// app's window, then the clearance cookies and User-Agent are reused for that site until they expire.
//
// A search never waits on a person: a site whose check is not cleared yet is left out of that
// search (CheckNeededError) the moment its check is put in front of the person, and joins the
// next search once the person has passed it (the check carries on by itself and the cookie is
// cached). So that checks cannot pile up or stay open for ever:
// - only one check is on screen at a time; a second site that needs a person waits its turn
//   (its search simply leaves it out, and the next search asks again);
// - a shown check closes by itself after humanMs, and a site whose check was closed, timed out
//   or cannot be passed is not asked again for declinedMs;
// - a site that refuses the clearance it just handed out is not asked again for declinedMs either:
//   asking again would only bring the person back to the same box.
//
// Every state change goes to the main log as `[cloudflare] <site> <state> <host> (detail)`: shown,
// passed, failed, closed, refused, and a stored pass reused (once per pass) or dropped. A loop
// leaves a trace there. Cookies and tokens never go in it.
//
// The browser sits behind BrowserDriver so tests run without Electron (./electron-driver.ts).
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import type { PageArea } from '@shared/types'
import type { ServiceDeps } from '../deps'
import { challengeKind, looksLikeChallengePage, personCanAnswer, type ChallengeKind } from './detect'

export { isCloudflareChallenge, looksLikeChallengePage } from './detect'

/**
 * The site's check is not cleared and the search must not wait for it: a person has to pass it
 * (its check is on screen now, or another site's is, or the person closed it or it timed out),
 * or it cannot be passed here at all. Searches leave the site out; it is not a fault of the site.
 */
export class CheckNeededError extends AppError {
  constructor(
    readonly site: string,
    readonly reason: 'shown' | 'busy' | 'declined' | 'unpassable'
  ) {
    super(
      'FORBIDDEN',
      reason === 'shown'
        ? `The check for ${site} is waiting for a person`
        : reason === 'busy'
          ? `The check for ${site} is waiting for another check to finish`
          : reason === 'declined'
            ? `The check for ${site} was not passed; not asking again yet`
            : `The check for ${site} cannot be passed in the built-in browser`
    )
    this.name = 'CheckNeededError'
  }
}

export interface Clearance {
  /** Cookie header value: "cf_clearance=…; other=…". */
  cookies: string
  /** The User-Agent the cookie is bound to; requests must send exactly this. */
  userAgent: string
  expiresAt: string
}

export interface CloudflareSolver {
  /** Resolves once the site lets us in; emits cloudflare.check while a person is asked. */
  clearance(url: string, site: string): Promise<Clearance>
  /**
   * The site answered with its check to a request carrying the host's clearance, which is dropped.
   * One the site took before has simply run out, and the next request opens the check again. One
   * it never took means the site will not take it from us: asking the person again would only loop
   * (they pass, the site refuses, they are asked again), so the site is not offered again for
   * declinedMs.
   */
  refused(url: string, site: string, acceptedBefore: boolean): void
}

export interface BrowserCookie {
  name: string
  value: string
  /** Epoch seconds; absent for a session cookie. */
  expires?: number
}

/** The check a person is looking at, in the box the app draws for it. Nothing happens when there is none. */
export interface CheckScreen {
  /** Lays the site's page over this part of the app's window. */
  place(area: PageArea): void
  /** The person closed the box. */
  dismiss(): void
}

/** One site's page. Created hidden. */
export interface BrowserWindowHandle extends CheckScreen {
  /** Navigates and resolves when the first page finished loading (a challenge page counts). */
  load(url: string): Promise<void>
  /** The current page's markup; null while show() has it loading. Rejects when the page is gone. */
  html(): Promise<string | null>
  /** Cookies the site has set. */
  cookies(url: string): Promise<BrowserCookie[]>
  userAgent(): string
  /** Puts the site in front of the person, in the app's window; the page may load again for it. */
  show(): void
  /** True once the person closed the check, or the app's window went away. */
  closedByUser(): boolean
  close(): void
}

export interface BrowserDriver {
  open(): BrowserWindowHandle
}

export interface SolverOptions {
  driver: BrowserDriver
  /** How long the hidden page gets to pass by itself before a person is asked. Default 10 s. */
  autoSolveMs?: number
  /** How long a person gets once the check is shown; then it closes. Default 2 min. */
  humanMs?: number
  /** How long a site whose check was not passed is left alone. Default 10 min. */
  declinedMs?: number
  pollMs?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** The main log; default console.info with a `[cloudflare]` prefix. */
  log?: (message: string) => void
}

const FALLBACK_LIFETIME_MS = 30 * 60_000
const SAFETY_MARGIN_MS = 60_000

export function createCloudflareSolver(deps: Pick<ServiceDeps, 'events'>, options: SolverOptions): CloudflareSolver & CheckScreen {
  const { driver, autoSolveMs = 10_000, humanMs = 120_000, declinedMs = 600_000, pollMs = 500, sleep = delay, now = Date.now } = options
  const log = options.log ?? ((message: string) => console.info(`[cloudflare] ${message}`))
  const say = (site: string, state: string, host: string, detail?: string) => log(`${site} ${state} ${host}${detail ? ` (${detail})` : ''}`)
  const notAgain = `not asked again for ${Math.round(declinedMs / 60_000)} min`
  const cache = new Map<string, Clearance>()
  /** Stored passes whose reuse is already in the log: one line per pass, not one per request. */
  const reuseLogged = new WeakSet<Clearance>()
  /** Host → the check being solved, and a gate that rejects the moment it is put in front of a person. */
  const inflight = new Map<string, { run: Promise<Clearance>; gate: Promise<never> }>()
  /** Host → time before which its check is not offered again. */
  const declined = new Map<string, number>()
  /** The check on screen right now. */
  let onScreen: BrowserWindowHandle | null = null

  async function solve(url: string, site: string, host: string, shown: () => void): Promise<Clearance> {
    const win = driver.open()
    let shownAt: number | null = null
    let kind: ChallengeKind | null = null
    let closed = false
    let timedOut = false
    try {
      try {
        await win.load(url)
      } catch (error) {
        throw new AppError('NETWORK', `Could not open ${site}`, { cause: error })
      }
      const started = now()
      for (;;) {
        if (win.closedByUser()) {
          closed = true
          throw new AppError('FORBIDDEN', `The check for ${site} was closed before it finished`)
        }
        const html = await win.html()
        const cookies = await win.cookies(url)
        const cleared = cookies.find((c) => c.name === 'cf_clearance')
        // An older pass can still be in the cookies: only a finished page tells whether it counts.
        if (cleared && html !== null && !looksLikeChallengePage(html)) {
          if (shownAt !== null) deps.events.emit('cloudflare.check', { site, state: 'passed' })
          say(site, 'passed', host, shownAt === null ? 'by itself' : undefined)
          const lifetime = cleared.expires ? cleared.expires * 1000 - now() : FALLBACK_LIFETIME_MS
          return {
            cookies: cookies.map((c) => `${c.name}=${c.value}`).join('; '),
            userAgent: win.userAgent(),
            expiresAt: new Date(now() + Math.max(lifetime - SAFETY_MARGIN_MS, 0)).toISOString()
          }
        }
        if (shownAt === null) {
          kind = challengeKind(html ?? '') ?? kind
          if (kind === 'interactive' || now() - started >= autoSolveMs) {
            // Only a page that carries a box to tick is worth a person's time. A spinner nobody can click
            // ("non-interactive"), or a page whose check never started (it only says "Enable JavaScript
            // and cookies to continue"), will not clear for a person either.
            if (!personCanAnswer(kind, html ?? '')) throw new CheckNeededError(site, 'unpassable')
            if (onScreen !== null) throw new CheckNeededError(site, 'busy')
            onScreen = win
            win.show()
            shownAt = now()
            shown()
            deps.events.emit('cloudflare.check', { site, state: 'shown' })
            say(site, 'shown', host, kind === 'interactive' ? 'needs a tick' : 'did not pass by itself')
          }
        } else if (now() - shownAt >= humanMs) {
          timedOut = true
          throw new AppError('FORBIDDEN', `The check for ${site} did not pass in time`)
        }
        await sleep(pollMs)
      }
    } catch (error) {
      if (shownAt !== null) deps.events.emit('cloudflare.check', { site, state: 'failed' })
      const unpassable = error instanceof CheckNeededError && error.reason === 'unpassable'
      if (shownAt !== null || unpassable) declined.set(host, now() + declinedMs)
      if (closed) say(site, 'closed', host, notAgain)
      else if (timedOut) say(site, 'failed', host, `not passed in time; ${notAgain}`)
      else if (unpassable) say(site, 'failed', host, `cannot be passed in the built-in browser; ${notAgain}`)
      else if (error instanceof AppError && error.code === 'NETWORK') say(site, 'failed', host, 'could not open the site')
      else if (!(error instanceof CheckNeededError)) say(site, 'failed', host, shownAt === null ? 'error' : `error; ${notAgain}`)
      throw error
    } finally {
      if (shownAt !== null) onScreen = null
      win.close()
    }
  }

  return {
    place: (area) => onScreen?.place(area),
    dismiss: () => onScreen?.dismiss(),
    clearance(url, site) {
      const host = new URL(url).host
      const hit = cache.get(host)
      if (hit) {
        if (Date.parse(hit.expiresAt) > now()) {
          if (!reuseLogged.has(hit)) {
            reuseLogged.add(hit)
            say(site, 'reused', host, `stored pass, good until ${hit.expiresAt}`)
          }
          return Promise.resolve(hit)
        }
        cache.delete(host)
        say(site, 'dropped', host, 'stored pass ran out')
      }
      const until = declined.get(host)
      if (until !== undefined) {
        if (until > now()) return Promise.reject(new CheckNeededError(site, 'declined'))
        declined.delete(host)
      }
      // Whoever asks while a person is being asked, the one that started it included, is told at once
      // (a search never waits on a person); the check carries on and the cookie is cached when it passes.
      const running = inflight.get(host)
      if (running) return Promise.race([running.run, running.gate])
      let openGate: () => void = () => {}
      const gate = new Promise<never>((_, reject) => {
        openGate = () => reject(new CheckNeededError(site, 'shown'))
      })
      gate.catch(() => undefined)
      const run = solve(url, site, host, openGate)
        .then((clearance) => {
          cache.set(host, clearance)
          return clearance
        })
        .finally(() => inflight.delete(host))
      run.catch(() => undefined)
      inflight.set(host, { run, gate })
      return Promise.race([run, gate])
    },
    refused(url, site, acceptedBefore) {
      const host = new URL(url).host
      say(site, 'refused', host, acceptedBefore ? 'the site took this pass before; the next request asks again' : `the site never took this pass; ${notAgain}`)
      if (cache.delete(host)) say(site, 'dropped', host, 'stored pass refused')
      if (!acceptedBefore) declined.set(host, now() + declinedMs)
    }
  }
}
