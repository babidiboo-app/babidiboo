import { describe, expect, it, vi } from 'vitest'
import { AppError } from '@shared/errors'
import type { DebridCheck, SignupLink, SignupView } from '@shared/types'
import { createEventBus } from '../../app/events'
import { createPoliteClient } from '../../http/polite'
import { replay, type ReplayStep } from '@test/helpers/http'
import { createAllDebridPin } from './alldebridPin'
import { createRealDebridDevice } from './realdebridDevice'
import { createSignupService, type SignupBrowserOptions, type SignupService } from './index'

const AREA = { x: 0, y: 0, width: 800, height: 600 }
const PIN_URL = 'https://api.alldebrid.com/v4.1/pin/get?agent=babidiboo'
const CHECK_URL = 'https://api.alldebrid.com/v4/pin/check'
const RD = 'https://api.real-debrid.com/oauth/v2'

const pin = (code: string): ReplayStep => ({
  url: PIN_URL,
  body: { status: 'success', data: { pin: code, check: `check-${code}`, expires_in: 10, user_url: `https://alldebrid.com/pin/?pin=${code}` } }
})
const looked = (data: object): ReplayStep => ({ url: CHECK_URL, method: 'POST', body: { status: 'success', data } })
const pending = looked({ activated: false })
const accepted = looked({ activated: true, apikey: 'SECRET-KEY' })

/** The service over a scripted network and a page that only records; `tick` lets one wait between two looks end. */
function setup(steps: ReplayStep[], check: () => DebridCheck = () => ({ ok: true, username: 'ada', premiumUntil: '2099-03-03' })) {
  const net = replay(steps)
  const http = createPoliteClient({ transport: net.transport, sleep: async () => {}, baseDelayMs: 0 })
  let time = 0
  const now = () => time
  const waits: Array<() => void> = []
  const events = createEventBus()
  const views: SignupView[] = []
  events.subscribe((event, payload) => {
    if (event === 'signup.changed') views.push(payload as SignupView)
  })
  const loaded: string[] = []
  const closed = vi.fn()
  let page!: SignupBrowserOptions
  const checkKey = vi.fn(async () => check())
  const listen = vi.fn<(on: boolean) => void>()
  const saveC411Key = vi.fn<(key: string) => Promise<void>>(async () => {})
  const service = createSignupService(events, {
    browser: {
      open(options) {
        page = options
        return { load: (url) => void loaded.push(url), place: () => {}, listen, close: closed }
      }
    },
    links: { alldebrid: createAllDebridPin(http, now), realdebrid: createRealDebridDevice(http, now) },
    checkKey,
    saveC411Key,
    now,
    sleep(ms, signal) {
      const { promise, resolve, reject } = Promise.withResolvers<void>()
      signal.addEventListener('abort', () => reject(signal.reason))
      waits.push(() => {
        time += ms
        resolve()
      })
      return promise
    }
  })
  const until = (state: SignupLink['state']) => vi.waitFor(() => expect(views.at(-1)?.link?.state).toBe(state))
  const tick = async () => {
    await vi.waitFor(() => expect(waits).not.toHaveLength(0))
    waits.shift()!()
  }
  return { service, net, views, loaded, closed, checkKey, listen, saveC411Key, until, tick, waits, page: () => page }
}

const open = (s: { service: SignupService }, over: Partial<Parameters<SignupService['open']>[0]> = {}) =>
  s.service.open({ site: 'alldebrid', step: 'allow', area: AREA, fresh: false, ...over })

describe('connecting without a copied key', () => {
  it('asks for a code only at the step that needs it, then connects', async () => {
    const s = setup([pin('AAAA'), pending, accepted])
    open(s, { step: 'signin' })
    expect(s.net.requests).toHaveLength(0)
    s.service.show('allow')
    await s.until('waiting')
    expect(s.loaded.at(-1)).toBe('https://alldebrid.com/pin/?pin=AAAA')
    await s.tick()
    await s.tick()
    await s.until('connected')
    expect(s.checkKey).toHaveBeenCalledWith('alldebrid', 'SECRET-KEY', undefined)
    expect(JSON.stringify(s.views)).not.toContain('SECRET-KEY')
  })

  it('says a code ran out, and gets a fresh one when asked', async () => {
    const s = setup([pin('AAAA'), pending, pending, pin('BBBB')])
    open(s)
    await s.tick()
    await s.tick()
    await s.until('expired')
    s.service.show('allow')
    await s.until('waiting')
    expect(s.views.at(-1)!.link).toEqual({ state: 'waiting', code: 'BBBB', offline: false })
  })

  it('stops looking once the window is closed', async () => {
    const s = setup([pin('AAAA')])
    open(s)
    await s.until('waiting')
    await vi.waitFor(() => expect(s.waits).toHaveLength(1))
    s.service.close()
    await s.tick()
    await new Promise((resolve) => setImmediate(resolve))
    expect(s.net.requests).toHaveLength(1)
    expect(s.closed).toHaveBeenCalledTimes(1)
    expect(s.checkKey).not.toHaveBeenCalled()
  })

  it('keeps looking through a lost connection, and says so meanwhile', async () => {
    const s = setup([pin('AAAA'), { ...pending, fail: new AppError('NETWORK', 'offline') }, accepted])
    open(s)
    await s.tick()
    await vi.waitFor(() => expect(s.views.at(-1)!.link).toMatchObject({ state: 'waiting', offline: true }))
    await s.tick()
    await s.until('connected')
  })

  it('tells an account with no plan apart, and lets the user go and choose one', async () => {
    const s = setup([pin('AAAA'), accepted], () => ({ ok: false, reason: 'expired' }))
    open(s)
    await s.tick()
    await s.until('failed')
    expect(s.views.at(-1)!.link).toEqual({ state: 'failed', reason: 'noPlan' })
    s.service.show('plan')
    expect(s.loaded.at(-1)).toBe('https://alldebrid.com/offer/')
    expect(s.views.at(-1)!.link).toBeNull()
  })

  it('forgets who was signed in on the site when another account is wanted', () => {
    const s = setup([])
    open(s, { step: 'signin', fresh: true })
    expect(s.page().fresh).toBe(true)
  })

  it('Real-Debrid: hands over the key with what renews it, and shows neither', async () => {
    const s = setup([
      {
        url: /\/device\/code\?.*new_credentials=yes/,
        body: { device_code: 'DEVICE', user_code: 'UUUU', interval: 5, expires_in: 900, verification_url: 'https://real-debrid.com/device', direct_verification_url: 'https://real-debrid.com/authorize?device_id=DEVICE' }
      },
      { url: /\/device\/credentials/, status: 403, body: { client_id: null, client_secret: null } },
      { url: /\/device\/credentials/, body: { client_id: 'MINE', client_secret: 'HUSH' } },
      { url: `${RD}/token`, method: 'POST', fail: new AppError('NETWORK', 'offline') },
      { url: `${RD}/token`, method: 'POST', body: { access_token: 'SECRET-KEY', refresh_token: 'AGAIN', expires_in: 3600 } }
    ])
    open(s, { site: 'realdebrid' })
    await s.until('waiting')
    expect(s.views.at(-1)!.link).toMatchObject({ code: null })
    await s.tick()
    await s.tick()
    await s.tick()
    await s.until('connected')
    expect(s.checkKey).toHaveBeenCalledWith('realdebrid', 'SECRET-KEY', { clientId: 'MINE', clientSecret: 'HUSH', refreshToken: 'AGAIN', expiresAt: 15_000 + 3_600_000 })
    expect(JSON.stringify(s.views)).not.toMatch(/SECRET-KEY|HUSH|AGAIN|DEVICE/)
    s.net.assertDone()
  })
})

describe('picking up a new C411 key', () => {
  const KEYS = 'https://c411.org/user/integrations'
  const CREATE = 'https://c411.org/api/profile/api-keys'
  const NEW_KEY = JSON.stringify({ apiKey: 'NEW-KEY', key: { keyLastFour: '-KEY' } })

  /** C411 at a step, with a page of it on show. */
  function at(step: 'signin' | 'connect', url = KEYS) {
    const s = setup([])
    open(s, { site: 'c411', step })
    s.page().onPage({ url, status: 'ready' })
    return s
  }

  /** What the page asks and gets back, as the browser would hand it over. */
  function answer(s: ReturnType<typeof setup>, body: string, method = 'POST', url = CREATE): boolean {
    const wanted = s.page().wantsAnswer(method, url)
    if (wanted) s.page().onAnswer(body)
    return wanted
  }

  it('checks and saves the key just created, and never shows it', async () => {
    const s = at('connect')
    expect(s.listen).toHaveBeenLastCalledWith(true)
    answer(s, NEW_KEY)
    await s.until('connected')
    expect(s.saveC411Key.mock.calls).toEqual([['NEW-KEY']])
    expect(JSON.stringify(s.views)).not.toContain('NEW-KEY')
  })

  it('takes nothing while no key was created: not the older ones, the passkey, the password or a refusal', () => {
    const s = at('connect')
    expect(answer(s, '{"keys":[{"keyLastFour":"abcd"}]}', 'GET')).toBe(false)
    expect(answer(s, '{"passkey":"0123456789abcdef0123456789abcdef"}', 'GET', 'https://c411.org/api/profile/tracker')).toBe(false)
    expect(answer(s, '{"proofToken":"PROOF"}', 'POST', `${CREATE}/proof`)).toBe(false)
    expect(answer(s, NEW_KEY, 'POST', 'https://c411.org.evil.example/api/profile/api-keys')).toBe(false)
    answer(s, '{"statusCode":400,"message":"Trop de clés"}')
    answer(s, '<html>502</html>')
    expect(s.saveC411Key).not.toHaveBeenCalled()
    expect(s.views.at(-1)!.link).toBeNull()
  })

  it('looks at no other page and at no other step', () => {
    for (const s of [at('connect', 'https://c411.org/login'), at('connect', `${KEYS}/guide`), at('signin')]) {
      expect(s.listen).toHaveBeenLastCalledWith(false)
      expect(answer(s, NEW_KEY)).toBe(false)
    }
    const s = at('connect')
    s.service.show('signin')
    expect(s.listen).toHaveBeenLastCalledWith(false)
    s.page().onAnswer(NEW_KEY)
    expect(s.saveC411Key).not.toHaveBeenCalled()
  })

  it('says when the site refuses the key, apart from a check that could not be made, and logs no key', async () => {
    const log = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const s = at('connect')
    s.saveC411Key.mockRejectedValueOnce(new AppError('FORBIDDEN', 'HTTP 403 https://c411.org/api?apikey=NEW-KEY'))
    answer(s, NEW_KEY)
    await s.until('failed')
    expect(s.views.at(-1)!.link).toEqual({ state: 'failed', reason: 'refused' })
    s.saveC411Key.mockRejectedValueOnce(new AppError('NOT_IMPLEMENTED', 'no'))
    answer(s, NEW_KEY)
    await vi.waitFor(() => expect(s.views.at(-1)!.link).toEqual({ state: 'failed', reason: 'network' }))
    expect(JSON.stringify([log.mock.calls, s.views])).not.toContain('NEW-KEY')
    log.mockRestore()
  })

  it('keeps the key while the site cannot be reached, even when the page is opened again', async () => {
    const s = at('connect')
    s.saveC411Key.mockRejectedValueOnce(new AppError('NETWORK', 'offline'))
    answer(s, NEW_KEY)
    await vi.waitFor(() => expect(s.views.at(-1)!.link).toEqual({ state: 'checking', offline: true }))
    s.service.show('connect')
    expect(s.loaded).toEqual([KEYS, KEYS])
    await s.tick()
    await s.until('connected')
    expect(s.saveC411Key.mock.calls).toEqual([['NEW-KEY'], ['NEW-KEY']])
  })
})

describe('pages the window may open', () => {
  const bank = 'https://bank.example/3ds'

  it('keeps to the site, except while paying', () => {
    const s = setup([])
    open(s, { step: 'account' })
    const { allow, allowBlankPopup } = s.page()
    expect(allow('https://alldebrid.com/register/')).toBe('https://alldebrid.com/register/')
    expect(allow(bank)).toBeNull()
    expect(allow('https://alldebrid.com.evil.example/')).toBeNull()
    expect(allowBlankPopup()).toBe(false)
    s.service.show('plan')
    expect(allow(bank)).toBe(bank)
    expect(allow('http://bank.example/')).toBeNull()
    expect(allow('file:///etc/passwd')).toBeNull()
    expect(allowBlankPopup()).toBe(true)
  })

  it('lets the user pay from another step, once they opened the plans themselves', () => {
    const s = setup([])
    open(s, { step: 'signin' })
    s.page().onPage({ url: 'https://alldebrid.com/offer/', status: 'ready' })
    expect(s.page().allow(bank)).toBe(bank)
  })

  it('never leaves C411', () => {
    const s = setup([])
    open(s, { site: 'c411', step: 'account' })
    expect(s.page().allow('https://c411.org/login')).toBe('https://c411.org/login')
    expect(s.page().allow(bank)).toBeNull()
  })
})
