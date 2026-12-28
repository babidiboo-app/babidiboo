import { describe, expect, it } from 'vitest'
import { fixture } from '@test/helpers/http'
import { createPoliteClient, USER_AGENT, type HttpRequest, type HttpResponse, type Transport } from '../../http/polite'
import { createEventBus } from '../../app/events'
import { createCloudflareSolver, type BrowserDriver, type CloudflareSolver } from '../cloudflare'
import { abortable, BROWSER_UA_HEADER, browserIdentityTransport, ChallengedError, createSender, DeadlineError } from './sender'

const challenge = fixture('indexers', 'cloudflare-challenge.html')
const blocked = (): HttpResponse => ({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: new TextEncoder().encode(challenge) })
const page = (text: string, status = 200): HttpResponse => ({ status, headers: {}, body: new TextEncoder().encode(text) })

function setup(plain: (r: HttpRequest) => HttpResponse, browser: (r: HttpRequest) => HttpResponse) {
  const plainSeen: HttpRequest[] = []
  const browserSeen: HttpRequest[] = []
  const wire = (seen: HttpRequest[], handle: (r: HttpRequest) => HttpResponse): Transport => async (r) => {
    seen.push(r)
    return handle(r)
  }
  const http = createPoliteClient({ transport: wire(plainSeen, plain), sleep: async () => {} })
  const browserHttp = createPoliteClient({ transport: browserIdentityTransport(wire(browserSeen, browser)), sleep: async () => {} })
  let checks = 0
  const refused: [string, boolean][] = []
  const cloudflare: CloudflareSolver = {
    clearance: async () => {
      checks++
      return { cookies: 'cf_clearance=tok', userAgent: 'Mozilla/5.0 Window', expiresAt: '2099-01-01T00:00:00Z' }
    },
    refused: (url, _site, acceptedBefore) => void refused.push([url, acceptedBefore])
  }
  let clock = 0
  const sleeps: number[] = []
  const sender = createSender({ http, browserHttp, cloudflare, sleep: async (ms) => void (clock += ms, sleeps.push(ms)), now: () => clock })
  return { sender, plainSeen, browserSeen, checks: () => checks, refused, sleeps }
}

describe('sender', () => {
  it('sends a normal request through the polite client and decodes the body', async () => {
    const { sender, plainSeen, browserSeen } = setup(() => page('hello'), () => page('unused'))
    const res = await sender.send({ name: 'Site' }, { url: 'https://s.test/a' })
    expect(res.text).toBe('hello')
    expect(plainSeen).toHaveLength(1)
    expect(browserSeen).toEqual([])
  })

  it('on a Cloudflare check, gets a clearance and repeats the request with its cookie and User-Agent', async () => {
    const { sender, plainSeen, browserSeen, checks } = setup(blocked, () => page('real answer'))
    const res = await sender.send({ name: 'Site' }, { url: 'https://s.test/a', headers: { cookie: 'a=1' } })
    expect(res.text).toBe('real answer')
    expect(plainSeen).toHaveLength(1)
    expect(checks()).toBe(1)
    expect(browserSeen[0]!.headers).toMatchObject({ cookie: 'a=1; cf_clearance=tok', 'user-agent': 'Mozilla/5.0 Window' })
    expect(browserSeen[0]!.headers).not.toHaveProperty(BROWSER_UA_HEADER)
  })

  it('goes straight through the window afterwards for that host, and keeps the plain path for others', async () => {
    const { sender, plainSeen, browserSeen } = setup((r) => (r.url.includes('s.test') ? blocked() : page('plain')), () => page('browser'))
    await sender.send({ name: 'Site' }, { url: 'https://s.test/a' })
    await sender.send({ name: 'Site' }, { url: 'https://s.test/b' })
    expect(plainSeen.map((r) => r.url)).toEqual(['https://s.test/a'])
    expect(browserSeen.map((r) => r.url)).toEqual(['https://s.test/a', 'https://s.test/b'])
    expect((await sender.send({ name: 'Other' }, { url: 'https://other.test/' })).text).toBe('plain')
  })

  it('tells the solver when the site refuses a clearance it never took, and gives up', async () => {
    const { sender, checks, refused } = setup(blocked, blocked)
    await expect(sender.send({ name: 'Site' }, { url: 'https://s.test/a' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(refused).toEqual([['https://s.test/a', false]])
    expect(checks()).toBe(1)
  })

  it('says so when the refused clearance is one the site took before, and asks for another', async () => {
    let answers = 0
    const { sender, checks, refused } = setup(blocked, () => (answers++ === 0 ? page('real answer') : blocked()))
    await sender.send({ name: 'Site' }, { url: 'https://s.test/a' })
    expect(refused).toEqual([])
    await expect(sender.send({ name: 'Site' }, { url: 'https://s.test/b' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(refused).toEqual([
      ['https://s.test/b', true],
      ['https://s.test/b', true]
    ])
    expect(checks()).toBe(3)
  })

  it('turns other bad statuses into NETWORK errors', async () => {
    const { sender } = setup(() => page('nope', 404), () => page('unused'))
    await expect(sender.send({ name: 'Site' }, { url: 'https://s.test/a' })).rejects.toMatchObject({ code: 'NETWORK' })
  })

  it('spaces requests to one host by the definition delay', async () => {
    const { sender, sleeps } = setup(() => page('x'), () => page('x'))
    const target = { name: 'Site', delaySeconds: 2 }
    await sender.send(target, { url: 'https://s.test/a' })
    await sender.send(target, { url: 'https://s.test/b' })
    await sender.send({ name: 'Other', delaySeconds: 2 }, { url: 'https://o.test/a' })
    expect(sleeps).toEqual([2000])
  })

  it('decodes bodies in the definition encoding', async () => {
    const { sender } = setup(() => ({ status: 200, headers: {}, body: Uint8Array.from([0x63, 0x61, 0x66, 0xe9]) }), () => page(''))
    expect((await sender.send({ name: 'Site', encoding: 'iso-8859-1' }, { url: 'https://s.test/' })).text).toBe('café')
  })
})

describe('sender: a trial of an address', () => {
  it('ends in a ChallengedError on a Cloudflare check, without opening the check window or a second request', async () => {
    const { sender, browserSeen, checks } = setup(blocked, () => page('unused'))
    await expect(sender.send({ name: 'Site', probe: true }, { url: 'https://s.test/a' })).rejects.toBeInstanceOf(ChallengedError)
    expect(checks()).toBe(0)
    expect(browserSeen).toEqual([])
  })

  it('answers like any request when there is no check', async () => {
    const { sender } = setup(() => page('hello'), () => page('unused'))
    expect(await sender.send({ name: 'Site', probe: true }, { url: 'https://s.test/a' })).toMatchObject({ text: 'hello', challenged: false })
  })

  it('goes through the window for a host whose check this app already passed', async () => {
    const { sender, checks } = setup(blocked, () => page('real answer'))
    await sender.send({ name: 'Site' }, { url: 'https://s.test/a' })
    const res = await sender.send({ name: 'Site', probe: true }, { url: 'https://s.test/b' })
    expect(res).toMatchObject({ text: 'real answer', challenged: true })
    expect(checks()).toBe(2)
  })
})

describe('sender: how long an answer took', () => {
  it('reports the time of the request itself, not the pause before it', async () => {
    let clock = 0
    const http = createPoliteClient({ transport: async () => (clock += 250, page('x')), sleep: async () => {} })
    const sender = createSender({ http, browserHttp: http, cloudflare: { clearance: () => Promise.reject(new Error('no check')), refused: () => {} }, sleep: async (ms) => void (clock += ms), now: () => clock })
    const target = { name: 'Site', delaySeconds: 2 }
    await sender.send(target, { url: 'https://s.test/a' })
    const second = await sender.send(target, { url: 'https://s.test/b' })
    expect(second.ms).toBe(250)
  })

  it('after a check it is the time of the request through the window, without the time the check took', async () => {
    let clock = 0
    const plain = createPoliteClient({ transport: async () => blocked(), sleep: async () => {} })
    const browserHttp = createPoliteClient({ transport: browserIdentityTransport(async () => (clock += 400, page('ok'))), sleep: async () => {} })
    const cloudflare: CloudflareSolver = { clearance: async () => (clock += 9000, { cookies: 'c=1', userAgent: 'UA', expiresAt: '2099-01-01T00:00:00Z' }), refused: () => {} }
    const sender = createSender({ http: plain, browserHttp, cloudflare, now: () => clock })
    expect(await sender.send({ name: 'Site' }, { url: 'https://s.test/a' })).toMatchObject({ ms: 400, challenged: true })
  })
})

describe('browserIdentityTransport', () => {
  it('moves the browser User-Agent into place over the polite client stamp', async () => {
    const seen: HttpRequest[] = []
    const client = createPoliteClient({ transport: browserIdentityTransport(async (r) => (seen.push(r), page('ok'))), sleep: async () => {} })
    await client.request({ url: 'https://s.test/', headers: { [BROWSER_UA_HEADER]: 'Mozilla/5.0 Window' } })
    await client.request({ url: 'https://s.test/' })
    expect(seen[0]!.headers!['user-agent']).toBe('Mozilla/5.0 Window')
    expect(seen[1]!.headers!['user-agent']).toBe(USER_AGENT)
  })
})

describe('sender deadline', () => {
  it('abortable: gives the work\'s answer, or a DeadlineError the moment the signal fires', async () => {
    expect(await abortable(Promise.resolve(5), undefined)).toBe(5)
    expect(await abortable(Promise.resolve(6), new AbortController().signal)).toBe(6)
    const controller = new AbortController()
    const pending = abortable(new Promise<number>(() => {}), controller.signal)
    controller.abort()
    await expect(pending).rejects.toBeInstanceOf(DeadlineError)
    const early = new AbortController()
    early.abort()
    await expect(abortable(Promise.resolve(1), early.signal)).rejects.toBeInstanceOf(DeadlineError)
  })

  it('sends nothing once the signal has fired', async () => {
    const { sender, plainSeen } = setup(() => page('hello'), () => page('unused'))
    const controller = new AbortController()
    controller.abort()
    await expect(sender.send({ name: 'Site' }, { url: 'https://s.test/a' }, controller.signal)).rejects.toMatchObject({ name: 'DeadlineError', code: 'NETWORK' })
    expect(plainSeen).toEqual([])
  })

  it('stops waiting for a Cloudflare clearance when the signal fires', async () => {
    const plain = createPoliteClient({ transport: async () => blocked(), sleep: async () => {} })
    const cloudflare: CloudflareSolver = { clearance: () => new Promise(() => {}), refused: () => {} }
    const sender = createSender({ http: plain, browserHttp: plain, cloudflare })
    const controller = new AbortController()
    const sending = sender.send({ name: 'Site' }, { url: 'https://s.test/a' }, controller.signal)
    setTimeout(() => controller.abort(), 20)
    await expect(sending).rejects.toBeInstanceOf(DeadlineError)
  })

  it('stops waiting for the pacing gap between requests to one host when the signal fires', async () => {
    const plain = createPoliteClient({ transport: async () => page('ok'), sleep: async () => {} })
    const cloudflare: CloudflareSolver = { clearance: () => Promise.reject(new Error('unused')), refused: () => {} }
    let release: () => void = () => {}
    const sender = createSender({ http: plain, browserHttp: plain, cloudflare, sleep: () => new Promise<void>((resolve) => (release = resolve)), now: () => 0 })
    await sender.send({ name: 'Site', delaySeconds: 5 }, { url: 'https://s.test/a' })
    const controller = new AbortController()
    const second = sender.send({ name: 'Site', delaySeconds: 5 }, { url: 'https://s.test/b' }, controller.signal)
    controller.abort()
    await expect(second).rejects.toBeInstanceOf(DeadlineError)
    release()
  })
})

describe('sender with the real solver: the person is never sent round in circles', () => {
  /** A check window that passes by itself and hands out cf_clearance=tok for the Window User-Agent. */
  function windows() {
    const log = { opened: 0 }
    const driver: BrowserDriver = {
      open: () => {
        log.opened++
        return {
          load: async () => {},
          html: async () => '<html><title>Results</title></html>',
          cookies: async () => [{ name: 'cf_clearance', value: 'tok', expires: 4_000_000_000 }],
          userAgent: () => 'Mozilla/5.0 Window',
          show: () => {},
          place: () => {},
          dismiss: () => {},
          closedByUser: () => false,
          close: () => {}
        }
      }
    }
    return { driver, log }
  }

  function build(accepts: (r: HttpRequest) => boolean) {
    const { driver, log } = windows()
    let clock = 1_000_000
    const cloudflare = createCloudflareSolver({ events: createEventBus() }, { driver, sleep: async (ms) => void (clock += ms), now: () => clock })
    const browserSeen: HttpRequest[] = []
    const http = createPoliteClient({ transport: async () => blocked(), sleep: async () => {} })
    const browserHttp = createPoliteClient({
      transport: browserIdentityTransport(async (r) => (browserSeen.push(r), accepts(r) ? page('results') : blocked())),
      sleep: async () => {}
    })
    const sender = createSender({ http, browserHttp, cloudflare, sleep: async (ms) => void (clock += ms), now: () => clock })
    return { sender, log, browserSeen, advance: (ms: number) => void (clock += ms) }
  }

  it('reuses a clearance the site accepts: one window, and every later request carries its cookie and User-Agent', async () => {
    const { sender, log, browserSeen } = build((r) => r.headers?.cookie === 'cf_clearance=tok' && r.headers['user-agent'] === 'Mozilla/5.0 Window')
    for (const path of ['a', 'b', 'c']) expect((await sender.send({ name: 'Site' }, { url: `https://s.test/${path}` })).text).toBe('results')
    expect(log.opened).toBe(1)
    expect(browserSeen.map((r) => [r.headers?.cookie, r.headers?.['user-agent']])).toEqual(Array(3).fill(['cf_clearance=tok', 'Mozilla/5.0 Window']))
  })

  it('does not reopen the window, search after search, for a site that refuses the clearance it just handed out', async () => {
    const { sender, log, advance } = build(() => false)
    await expect(sender.send({ name: 'Site' }, { url: 'https://s.test/a' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(log.opened).toBe(1)
    for (const path of ['b', 'c']) await expect(sender.send({ name: 'Site' }, { url: `https://s.test/${path}` })).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'declined' })
    expect(log.opened).toBe(1)
    // After the pause the site gets one more window, no more.
    advance(600_000)
    await expect(sender.send({ name: 'Site' }, { url: 'https://s.test/d' })).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'declined' })
    expect(log.opened).toBe(2)
  })
})
