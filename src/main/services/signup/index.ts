// The sign-up window's logic (slice: signup): which step is open, and the connection that needs no
// copied key. The site's page itself is behind SignupBrowser (./electron-view.ts). A key only goes
// from the site to the check a pasted key gets (checkKey, saveC411Key): never to the renderer, never
// to the log.
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import { SIGNUP_PAGES, type DebridCheck, type DebridServiceId, type PageArea, type SignupLink, type SignupPage, type SignupSite, type SignupStep, type SignupView } from '@shared/types'
import type { EventBus } from '../../app/events'
import { describeError } from '../../app/logFile'
import { ApiFailure } from '../debrid/failure'
import type { DebridRenewal } from '../settings'
import { isKeyPage, isKeyRequest, newKeyIn } from './c411Key'
import type { LinkRequest, Linked, LinkSource } from './link'
import { allowedAddress, isPlanPage } from './navigation'

/** Between two checks of a new C411 key, while the site cannot be reached or wants a human check first. */
const KEY_RECHECK_MS = 5000

/** One open page of a site, laid over the main window. */
export interface SignupSurface {
  load(url: string): void
  place(area: PageArea): void
  /** Whether the site's answers to its page are looked at (wantsAnswer, onAnswer); off at first. */
  listen(on: boolean): void
  close(): void
}

export interface SignupBrowserOptions {
  area: PageArea
  /** Forget who was signed in on the sites before the first page. */
  fresh: boolean
  /** The address a page may open as, or null; asked for every navigation and popup. */
  allow(url: string): string | null
  /** May a page open an empty popup, to fill in afterwards (payment pages do)? */
  allowBlankPopup(): boolean
  onPage(page: Pick<SignupPage, 'url' | 'status'>): void
  onBlocked(host: string): void
  /** Whether the answer to this request of the page is to be read; asked before anything of it is. */
  wantsAnswer(method: string, url: string): boolean
  onAnswer(body: string): void
  /** The app's own window went away or reloaded. */
  onGone(): void
}

export interface SignupBrowser {
  open(options: SignupBrowserOptions): SignupSurface
}

export interface SignupService {
  open(request: { site: SignupSite; step: SignupStep; area: PageArea; fresh: boolean }): void
  /** Opens a step's page; on the step already open, its page again, or a new request when the last one is over. */
  show(step: SignupStep): void
  place(area: PageArea): void
  close(): void
  /** The open step's address, for the user's own browser. */
  browserAddress(): string
}

export interface SignupOptions {
  browser: SignupBrowser
  links: Record<DebridServiceId, LinkSource>
  checkKey(service: DebridServiceId, key: string, renewal?: DebridRenewal): Promise<DebridCheck>
  /** Checks a C411 key and saves the account; throws when the site refuses it or cannot be asked. */
  saveC411Key(key: string): Promise<unknown>
  sleep?: (ms: number, signal: AbortSignal) => Promise<void>
  now?: () => number
}

interface Run {
  view: SignupView
  surface: SignupSurface
  /** Stops the connection under way. */
  linking: AbortController | null
  /** Where the user accepts, while a request is open. */
  linkPage: string | null
  /** The user went to the plans on their own. */
  sawPlans: boolean
}

export function createSignupService(events: EventBus, options: SignupOptions): SignupService {
  const { browser, links, checkKey, saveC411Key } = options
  const sleep = options.sleep ?? ((ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }))
  const now = options.now ?? Date.now
  let run: Run | null = null

  function change(target: Run, patch: Partial<SignupView>): void {
    if (run !== target) return
    target.view = { ...target.view, ...patch }
    events.emit('signup.changed', target.view)
  }

  function current(): Run {
    if (!run) throw new AppError('INVALID_REQUEST', 'No sign-up window is open')
    return run
  }

  function stopLinking(target: Run): void {
    target.linking?.abort()
    target.linking = null
    target.linkPage = null
  }

  /** Runs `op` until it answers; network trouble and "busy" only mean "look again later". */
  async function patiently<T>(op: () => Promise<T | null>, everyMs: number, until: number, signal: AbortSignal, offline: (is: boolean) => void): Promise<T> {
    for (;;) {
      if (now() >= until) throw new ApiFailure('notFound', 'The code ran out')
      await sleep(everyMs, signal)
      try {
        const answer = await op()
        if (answer !== null) return answer
        offline(false)
      } catch (error) {
        if (signal.aborted || !isTemporary(error)) throw error
        offline(true)
      }
    }
  }

  async function link(target: Run, service: DebridServiceId): Promise<void> {
    const stop = new AbortController()
    const { signal } = stop
    target.linking = stop
    const say = (state: SignupLink) => {
      if (!signal.aborted) change(target, { link: state })
    }
    say({ state: 'asking' })
    try {
      const request: LinkRequest = await links[service](signal)
      signal.throwIfAborted()
      const page = allowedAddress(request.pageUrl, service, false)
      if (!page) throw new ApiFailure('refused', 'The service sent the user to another site')
      const { code } = request
      target.linkPage = page
      say({ state: 'waiting', code, offline: false })
      target.surface.load(page)
      let offline = false
      const linked: Linked = await patiently(() => request.check(signal), request.everyMs, request.expiresAt, signal, (is) => {
        if (is !== offline) say({ state: 'waiting', code, offline: (offline = is) })
      })
      signal.throwIfAborted()
      say({ state: 'checking', offline: false })
      let checked = await checkKey(service, linked.key, linked.renewal)
      while (!checked.ok && checked.reason === 'network') {
        say({ state: 'checking', offline: true })
        await sleep(request.everyMs, signal)
        checked = await checkKey(service, linked.key, linked.renewal)
      }
      say(checked.ok ? { state: 'connected' } : { state: 'failed', reason: checked.reason === 'expired' ? 'noPlan' : 'refused' })
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiFailure && error.kind === 'notFound') return say({ state: 'expired' })
      console.warn(`[signup] ${service} could not be connected: ${describeError(error)}`)
      say({ state: 'failed', reason: isTemporary(error) ? 'network' : 'refused' })
    } finally {
      if (target.linking === stop) stopLinking(target)
    }
  }

  /** The user is where C411 hands out a new key, at the step that needs one. */
  const awaitsKey = ({ view }: Run) => view.site === 'c411' && view.step === 'connect' && isKeyPage(view.page.url)

  /** The site shows a key once, so it is kept here until it could be checked. */
  async function connectC411(target: Run, key: string): Promise<void> {
    stopLinking(target)
    const stop = new AbortController()
    const { signal } = stop
    target.linking = stop
    const say = (state: SignupLink) => {
      if (!signal.aborted) change(target, { link: state })
    }
    say({ state: 'checking', offline: false })
    try {
      for (;;) {
        try {
          await saveC411Key(key)
          return say({ state: 'connected' })
        } catch (error) {
          if (signal.aborted || !isTemporary(error)) throw error
        }
        say({ state: 'checking', offline: true })
        await sleep(KEY_RECHECK_MS, signal)
      }
    } catch (error) {
      if (signal.aborted) return
      // Only the code: the message can hold the address asked, and the key with it.
      const code = error instanceof AppError ? error.code : 'unexpected error'
      console.warn(`[signup] the new C411 key was not saved: ${code}`)
      say({ state: 'failed', reason: code === 'FORBIDDEN' ? 'refused' : 'network' })
    } finally {
      if (target.linking === stop) stopLinking(target)
    }
  }

  function enter(target: Run, step: SignupStep): void {
    const { site, page } = target.view
    const address = SIGNUP_PAGES[site][step]
    if (address === undefined) throw new AppError('INVALID_REQUEST', `${site} has no step ${step}`)
    if (step === 'allow' && step === target.view.step && target.linkPage) {
      target.surface.load(target.linkPage)
      return
    }
    if (step === 'connect' && step === target.view.step && target.linking && address) {
      target.surface.load(address)
      return
    }
    stopLinking(target)
    target.sawPlans = false
    change(target, { step, page: { ...page, blocked: null }, link: null })
    target.surface.listen(awaitsKey(target))
    if (address) target.surface.load(address)
    if (step === 'allow' && site !== 'c411') void link(target, site)
  }

  function close(): void {
    const old = run
    run = null
    if (!old) return
    stopLinking(old)
    old.surface.close()
  }

  return {
    open({ site, step, area, fresh }) {
      if (SIGNUP_PAGES[site][step] === undefined) throw new AppError('INVALID_REQUEST', `${site} has no step ${step}`)
      close()
      const paying = () => target.view.step === 'plan' || target.sawPlans
      const surface = browser.open({
        area,
        fresh,
        allow: (url) => allowedAddress(url, site, paying()),
        allowBlankPopup: paying,
        onPage({ url, status }) {
          if (isPlanPage(url, site)) target.sawPlans = true
          // The query can carry a one-time code: it stays in main.
          const shown = URL.parse(url)
          const { page } = target.view
          change(target, { page: { url: shown ? `${shown.origin}${shown.pathname}` : page.url, status, blocked: status === 'loading' ? null : page.blocked } })
          if (run === target) surface.listen(awaitsKey(target))
        },
        onBlocked: (host) => change(target, { page: { ...target.view.page, blocked: host } }),
        wantsAnswer: (method, url) => awaitsKey(target) && isKeyRequest(method, url),
        onAnswer(body) {
          const key = run === target && awaitsKey(target) ? newKeyIn(body) : null
          if (key !== null) void connectC411(target, key)
        },
        onGone: () => {
          if (run === target) close()
        }
      })
      const target: Run = {
        view: { site, step, page: { url: '', status: 'loading', blocked: null }, link: null },
        surface,
        linking: null,
        linkPage: null,
        sawPlans: false
      }
      run = target
      enter(target, step)
    },
    show: (step) => enter(current(), step),
    place: (area) => current().surface.place(area),
    close,
    browserAddress() {
      const { view, linkPage } = current()
      const pages = SIGNUP_PAGES[view.site]
      const address = linkPage ?? pages[view.step] ?? pages.signin ?? pages.plan
      if (!address) throw new AppError('INVALID_REQUEST', 'This step has no page')
      return address
    }
  }
}

/** Worth another look later: no connection, or the service is busy. */
function isTemporary(error: unknown): boolean {
  return error instanceof AppError ? error.code === 'NETWORK' || error.code === 'SERVICE_BUSY' : error instanceof ApiFailure && (error.kind === 'busy' || error.kind === 'network')
}
