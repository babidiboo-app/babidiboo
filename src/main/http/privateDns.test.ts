import { describe, expect, it } from 'vitest'
import {
  connectLookup,
  createPrivateDns,
  DNS_UNREACHABLE,
  dohServersForPrograms,
  hostResolverRules,
  isLocalName,
  NAME_NOT_FOUND,
  NETWORK_CHANGED,
  NETWORK_CHANGED_WAIT_MS,
  RETRY_WAITS_MS,
  UNREACHABLE_NOTICE_MS,
  type DnsHost,
  type ResolvedAddress
} from './privateDns'

const DOH_ANSWER: ResolvedAddress[] = [{ address: '203.0.113.10', family: 4 }]
const SYSTEM_ANSWER: ResolvedAddress[] = [{ address: '127.0.0.1', family: 4 }]

/**
 * A fake resolver pair: the DoH side answers DOH_ANSWER unless `doh` says otherwise; the system side always answers.
 * Waits between tries are recorded and return at once, so no test waits for real.
 */
function setup() {
  const calls = { configure: 0, doh: [] as string[], system: [] as string[], told: 0, waits: [] as number[], logs: [] as string[] }
  let doh: () => Promise<ResolvedAddress[]> = async () => DOH_ANSWER
  let clock = 1_000
  const host: DnsHost = {
    configure: () => void calls.configure++,
    resolve: (name) => {
      calls.doh.push(name)
      return doh()
    },
    system: async (name) => {
      calls.system.push(name)
      return SYSTEM_ANSWER
    }
  }
  const dns = createPrivateDns({
    host,
    now: () => clock,
    sleep: async (ms) => void calls.waits.push(ms),
    log: (message) => void calls.logs.push(message),
    onUnreachable: () => void calls.told++
  })
  return {
    dns,
    calls,
    dohFails: (message: string) => (doh = () => Promise.reject(new Error(message))),
    dohWorks: () => (doh = async () => DOH_ANSWER),
    dohAnswers: (answer: ResolvedAddress[]) => (doh = async () => answer),
    /** The next DoH answers in order: an Error message fails that try, `ok` answers DOH_ANSWER; then DoH works. */
    dohSequence: (...answers: (string | 'ok')[]) => {
      doh = () => {
        const next = answers.shift() ?? 'ok'
        return next === 'ok' ? Promise.resolve(DOH_ANSWER) : Promise.reject(new Error(next))
      }
    },
    /** DoH answers only when the returned function is called; every try until then waits on it. */
    dohHeld: () => {
      const { promise, resolve } = Promise.withResolvers<ResolvedAddress[]>()
      doh = () => promise
      return () => resolve(DOH_ANSWER)
    },
    advance: (ms: number) => (clock += ms)
  }
}

/** Every try of one lookup that never succeeds. */
const TRIES = RETRY_WAITS_MS.length + 1

describe('private DNS', () => {
  it('puts Chromium on DoH once, at start, and looks site names up over DoH only', async () => {
    const s = setup()
    expect(s.calls.configure).toBe(1)
    await expect(s.dns.lookup('1337x.to')).resolves.toEqual(DOH_ANSWER)
    expect(s.calls.doh).toEqual(['1337x.to'])
    expect(s.calls.system).toEqual([])
  })

  it('gives IPv4 addresses first, whatever order DoH answers in', async () => {
    const s = setup()
    const v6 = (address: string): ResolvedAddress => ({ address, family: 6 })
    const v4 = (address: string): ResolvedAddress => ({ address, family: 4 })
    s.dohAnswers([v6('2001:db8::1'), v6('2001:db8::2'), v4('203.0.113.10'), v4('203.0.113.11')])
    await expect(s.dns.lookup('1337x.to')).resolves.toEqual([v4('203.0.113.10'), v4('203.0.113.11'), v6('2001:db8::1'), v6('2001:db8::2')])
  })

  it('a name DoH says does not exist fails as not found, without asking the system', async () => {
    const s = setup()
    s.dohFails(NAME_NOT_FOUND)
    await expect(s.dns.lookup('no-such.example')).rejects.toMatchObject({ code: 'ENOTFOUND' })
    expect(s.calls.system).toEqual([])
    expect(s.calls.told).toBe(0)
  })

  it.each(['net::ERR_DNS_TIMED_OUT', 'net::ERR_DNS_SECURE_RESOLVER_HOSTNAME_RESOLUTION_FAILED', 'net::ERR_CONNECTION_REFUSED', 'net::ERR_INTERNET_DISCONNECTED'])(
    'never falls back to the system when no DoH server answers (%s): after every retry the lookup fails and the user is told once',
    async (message) => {
      const s = setup()
      s.dohFails(message)
      const error = await s.dns.lookup('1337x.to').catch((e: NodeJS.ErrnoException) => e)
      expect(error).toMatchObject({ code: DNS_UNREACHABLE })
      expect(s.calls.doh).toHaveLength(TRIES)
      expect(s.calls.waits).toEqual(RETRY_WAITS_MS)
      expect(s.calls.system).toEqual([])
      expect(s.calls.told).toBe(1)
      expect(s.calls.configure).toBe(1)
    }
  )

  it('absorbs a blip: a lookup that fails and then answers tells nobody and does not throw', async () => {
    const s = setup()
    s.dohSequence('net::ERR_DNS_TIMED_OUT', 'net::ERR_DNS_TIMED_OUT', 'ok')
    await expect(s.dns.lookup('api.alldebrid.com')).resolves.toEqual(DOH_ANSWER)
    expect(s.calls.doh).toHaveLength(3)
    expect(s.calls.waits).toEqual(RETRY_WAITS_MS.slice(0, 2))
    expect(s.calls.told).toBe(0)
    expect(s.calls.logs).toHaveLength(2)
  })

  it('tries again almost at once when the network changed under the lookup', async () => {
    const s = setup()
    s.dohSequence(NETWORK_CHANGED, 'ok')
    await expect(s.dns.lookup('api.alldebrid.com')).resolves.toEqual(DOH_ANSWER)
    expect(s.calls.waits).toEqual([NETWORK_CHANGED_WAIT_MS])
    expect(s.calls.told).toBe(0)
  })

  it('does not retry a name DoH says does not exist', async () => {
    const s = setup()
    s.dohSequence(NAME_NOT_FOUND)
    await expect(s.dns.lookup('no-such.example')).rejects.toMatchObject({ code: 'ENOTFOUND' })
    expect(s.calls.doh).toHaveLength(1)
    expect(s.calls.waits).toEqual([])
  })

  it('asks DoH once for lookups of the same name that overlap', async () => {
    const s = setup()
    const answer = s.dohHeld()
    const lookups = [s.dns.lookup('api.alldebrid.com'), s.dns.lookup('api.alldebrid.com'), s.dns.lookup('c411.org')]
    answer()
    for (const lookup of lookups) await expect(lookup).resolves.toEqual(DOH_ANSWER)
    expect(s.calls.doh).toEqual(['api.alldebrid.com', 'c411.org'])
    // Once it is over, the next lookup asks again.
    await s.dns.lookup('api.alldebrid.com')
    expect(s.calls.doh).toEqual(['api.alldebrid.com', 'c411.org', 'api.alldebrid.com'])
  })

  it('overlapping lookups that all fail share one set of retries and one notice', async () => {
    const s = setup()
    s.dohFails('net::ERR_DNS_TIMED_OUT')
    const errors = await Promise.all([s.dns.lookup('api.alldebrid.com'), s.dns.lookup('api.alldebrid.com')].map((l) => l.catch((e: NodeJS.ErrnoException) => e)))
    for (const error of errors) expect(error).toMatchObject({ code: DNS_UNREACHABLE })
    expect(s.calls.doh).toHaveLength(TRIES)
    expect(s.calls.told).toBe(1)
  })

  it('tells the user again only after a while, and asks DoH again on every lookup', async () => {
    const s = setup()
    s.dohFails('net::ERR_DNS_TIMED_OUT')
    await s.dns.lookup('1337x.to').catch(() => {})
    await s.dns.lookup('c411.org').catch(() => {})
    expect(s.calls.told).toBe(1)
    expect(s.calls.doh).toEqual([...Array<string>(TRIES).fill('1337x.to'), ...Array<string>(TRIES).fill('c411.org')])
    s.advance(UNREACHABLE_NOTICE_MS)
    await s.dns.lookup('c411.org').catch(() => {})
    expect(s.calls.told).toBe(2)
    s.dohWorks()
    await expect(s.dns.lookup('c411.org')).resolves.toEqual(DOH_ANSWER)
    expect(s.calls.system).toEqual([])
  })

  it.each(['localhost', 'nas', 'printer.local', 'box.lan', 'router.home.arpa', 'app.localhost', 'NAS.LOCAL.'])(
    'leaves the local name %s to the system',
    async (name) => {
      const s = setup()
      await expect(s.dns.lookup(name)).resolves.toEqual(SYSTEM_ANSWER)
      expect(s.calls.doh).toEqual([])
    }
  )

  it('returns IP addresses as they are, asking nobody', async () => {
    const s = setup()
    await expect(s.dns.lookup('127.0.0.1')).resolves.toEqual([{ address: '127.0.0.1', family: 4 }])
    await expect(s.dns.lookup('::1')).resolves.toEqual([{ address: '::1', family: 6 }])
    await expect(s.dns.lookup('[2001:db8::1]')).resolves.toEqual([{ address: '2001:db8::1', family: 6 }])
    expect(s.calls.doh).toEqual([])
    expect(s.calls.system).toEqual([])
  })
})

describe('reaching the DoH servers', () => {
  it('gives Chromium the address of every DoH server named by host name, so their names are never asked of the system', () => {
    expect(hostResolverRules()).toBe('MAP dns.mullvad.net 194.242.2.2')
  })

  it('hands programs the same servers, each named one with its address', () => {
    expect(dohServersForPrograms()).toBe('https://dns.mullvad.net/dns-query@194.242.2.2 https://9.9.9.10/dns-query https://1.1.1.1/dns-query')
  })
})

describe('isLocalName', () => {
  it('tells public names from local ones', () => {
    expect(isLocalName('dns.mullvad.net')).toBe(false)
    expect(isLocalName('1337x.to')).toBe(false)
    expect(isLocalName('mybox')).toBe(true)
    expect(isLocalName('mybox.internal')).toBe(true)
  })
})

describe('connectLookup', () => {
  const both: ResolvedAddress[] = [
    { address: '2001:db8::1', family: 6 },
    { address: '203.0.113.10', family: 4 }
  ]
  const run = (options: { family?: number | string; all?: boolean }, resolve = async () => both) => {
    const { promise, resolve: done } = Promise.withResolvers<unknown[]>()
    connectLookup(resolve)('site.example', options, (...args) => done(args))
    return promise
  }

  it('gives every address when Node asks for all', async () => {
    expect(await run({ all: true })).toEqual([null, both])
  })

  it('gives the first address of the asked family', async () => {
    expect(await run({ family: 4 })).toEqual([null, '203.0.113.10', 4])
    expect(await run({ family: 'IPv6' })).toEqual([null, '2001:db8::1', 6])
    expect(await run({})).toEqual([null, '2001:db8::1', 6])
  })

  it('reports ENOTFOUND when nothing of that family exists, and passes errors on', async () => {
    const [missing] = await run({ family: 4 }, async () => [both[0]!])
    expect(missing).toMatchObject({ code: 'ENOTFOUND' })
    const failure = Object.assign(new Error('getaddrinfo ENOTFOUND site.example'), { code: 'ENOTFOUND' })
    const [error] = await run({ all: true }, () => Promise.reject(failure))
    expect(error).toBe(failure)
  })
})
