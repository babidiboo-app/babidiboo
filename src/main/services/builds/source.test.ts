import { describe, expect, it } from 'vitest'
import { replay } from '@test/helpers/http'
import { createPoliteClient, type PoliteClient } from '../../http/polite'
import { BUILDS_GITHUB_URL, BUILDS_ONION_URLS, BUILDS_WEB_URLS } from '@shared/builds'
import { buildsRefusal, webDoorRefusal } from '../../app/web-door'
import { createBuildsSource, DOORS_EVERY_MS, type BuildsRoute, type BuildsSource } from './source'
import type { DoorBook } from './doors'
import type { Tor } from './tor'

const ONION = 'http://example.onion'
const WEB = 'https://builds.example.org'
const SOCKS = '127.0.0.1:9150'

interface Setup {
  builds: BuildsSource
  /** The direct client. */
  web: PoliteClient
  /** The client handed out for Tor's SOCKS port. */
  overTor: PoliteClient
  log: string[]
  socksSeen: string[]
}

// The web address is open to a direct contact (a packaged build) unless a test passes the refusal reason.
function setup(options: { onionUrls?: string[]; webUrls?: string[]; tor?: Tor | null; webRefused?: string | null; refused?: string | null } = {}): Setup {
  const web = createPoliteClient({ transport: replay([]).transport, sleep: async () => {} })
  const overTor = createPoliteClient({ transport: replay([]).transport, sleep: async () => {} })
  const log: string[] = []
  const socksSeen: string[] = []
  const builds = createBuildsSource({
    http: web,
    tor: options.tor === undefined ? fakeTor().tor : options.tor,
    webRefused: options.webRefused ?? null,
    refused: options.refused,
    onionUrls: options.onionUrls ?? [ONION],
    webUrls: options.webUrls ?? [WEB],
    torHttp: (socks) => (socksSeen.push(socks), overTor),
    log: (line) => void log.push(line)
  })
  return { builds, web, overTor, log, socksSeen }
}

function fakeTor(fail?: Error) {
  const counts = { acquired: 0, released: 0 }
  const tor: Tor = {
    async acquire() {
      if (fail) throw fail
      counts.acquired++
      return { socks: SOCKS, release: () => void counts.released++ }
    }
  }
  return { tor, counts }
}

/** Runs a job that fails everywhere and returns the routes it was tried on, as "via base". */
async function triedOn(s: Setup): Promise<string[]> {
  const tried: string[] = []
  await s.builds
    .run('job', async (route) => {
      tried.push(`${route.via} ${route.base}`)
      throw new Error('down')
    })
    .catch(() => {})
  return tried
}

describe('builds addresses', () => {
  it('are v3 onions over plain http and https web folder addresses, GitHub first, none with a trailing slash', () => {
    for (const url of BUILDS_ONION_URLS) expect(url).toMatch(/^http:\/\/[a-z2-7]{56}\.onion$/)
    for (const url of BUILDS_WEB_URLS) expect(url).toMatch(/^https:\/\/[^?#]+[^/]$/)
    expect(BUILDS_WEB_URLS[0]).toBe(BUILDS_GITHUB_URL)
  })
})

describe('createBuildsSource', () => {
  it('reaches the web address through a Tor exit first and stops there when it works', async () => {
    const { tor, counts } = fakeTor()
    const s = setup({ tor })
    const routes: BuildsRoute[] = []
    await expect(s.builds.run('job', async (route) => (routes.push(route), 'ok'))).resolves.toBe('ok')
    expect(routes).toEqual([{ via: 'tor', base: WEB, http: s.overTor, socks: SOCKS }])
    expect(s.socksSeen).toEqual([SOCKS])
    expect(counts).toEqual({ acquired: 1, released: 1 })
    expect(s.log).toEqual([`job: done over Tor at ${WEB}`])
  })

  it('then the onion address over the same Tor', async () => {
    const { tor, counts } = fakeTor()
    const s = setup({ tor })
    const routes: BuildsRoute[] = []
    const result = await s.builds.run('job', async (route) => {
      routes.push(route)
      if (route.base === WEB) throw new Error('exit refused')
      return 'ok'
    })
    expect(result).toBe('ok')
    expect(routes.map((r) => [r.via, r.base, r.socks])).toEqual([
      ['tor', WEB, SOCKS],
      ['tor', ONION, SOCKS]
    ])
    expect(counts).toEqual({ acquired: 1, released: 1 })
    expect(s.log).toEqual([`job: failed over Tor at ${WEB} (exit refused); trying the next address`, `job: done over Tor at ${ONION}`])
  })

  it('then, as a last resort, the web address directly, after releasing Tor', async () => {
    const { tor, counts } = fakeTor()
    const s = setup({ tor })
    const routes: BuildsRoute[] = []
    const result = await s.builds.run('job', async (route) => {
      routes.push(route)
      if (route.via === 'tor') throw new Error('no circuit')
      expect(counts.released).toBe(1)
      return 'ok'
    })
    expect(result).toBe('ok')
    expect(routes.map((r) => `${r.via} ${r.base}`)).toEqual([`tor ${WEB}`, `tor ${ONION}`, `web ${WEB}`])
    expect(routes.at(-1)).toEqual({ via: 'web', base: WEB, http: s.web, socks: null })
    expect(s.log.slice(-2)).toEqual(['job: trying the web address directly', `job: done over the web address at ${WEB}`])
  })

  it('rejects with the direct error when every route fails', async () => {
    const s = setup()
    await expect(
      s.builds.run('job', async (route) => {
        throw new Error(route.via === 'web' ? 'HTTP 503' : 'no circuit')
      })
    ).rejects.toThrow('HTTP 503')
  })

  it('goes straight to the direct route when Tor does not start, or cannot run here', async () => {
    const s = setup({ tor: fakeTor(new Error('Tor did not start within 90 s')).tor })
    expect(await triedOn(s)).toEqual([`web ${WEB}`])
    expect(s.log[0]).toBe('job: Tor did not start (Tor did not start within 90 s)')
    expect(await triedOn(setup({ tor: null }))).toEqual([`web ${WEB}`])
  })

  it('with no onion address, tries the web address through Tor, then directly', async () => {
    expect(await triedOn(setup({ onionUrls: [] }))).toEqual([`tor ${WEB}`, `web ${WEB}`])
  })
})

describe('createBuildsSource with the direct web address refused (dev run, BABIDIBOO_NO_WEB_DOOR)', () => {
  const refused = 'BABIDIBOO_NO_WEB_DOOR is set'

  it('still tries the web address through a Tor exit and the onion, never the web address directly', async () => {
    const s = setup({ webRefused: refused })
    expect(await triedOn(s)).toEqual([`tor ${WEB}`, `tor ${ONION}`])
    expect(s.log.at(-1)).toBe(`job: not trying the web address directly (${refused})`)
  })

  it('rejects with the Tor failure', async () => {
    const s = setup({ webRefused: 'not a packaged build' })
    await expect(s.builds.run('job', async () => Promise.reject(new Error('down')))).rejects.toMatchObject({
      code: 'NETWORK',
      message: expect.stringContaining('no address answered over Tor')
    })
  })

  it('contacts nothing when Tor cannot run either', async () => {
    for (const reason of ['not a packaged build', refused]) {
      const s = setup({ tor: null, webRefused: reason })
      expect(await triedOn(s)).toEqual([])
      await expect(s.builds.run('job', async () => 'ok')).rejects.toMatchObject({ code: 'NETWORK' })
    }
  })
})

describe('createBuildsSource with a door book (learned addresses)', () => {
  const LEARNED_ONION = 'http://learned.onion'
  const BUILTIN_ONION = 'http://builtin.onion'
  const LEARNED_WEB = 'https://learned.example.org'
  const BUILTIN_WEB = 'https://builtin.example.org'

  /** A client answering doors.json from `lists` (URL → body; missing = unreachable) and recording every URL. */
  function client(lists: Record<string, string>, seen: string[]) {
    return createPoliteClient({
      sleep: async () => {},
      transport: async (request) => {
        seen.push(request.url)
        const body = lists[request.url]
        if (body === undefined) throw new Error('unreachable')
        return { status: 200, headers: {}, body: new TextEncoder().encode(body) }
      }
    })
  }

  function setupBook(options: { webRefused?: string | null; lists?: Record<string, string>; now?: () => number } = {}) {
    const seen: string[] = []
    const directSeen: string[] = []
    const learned: [string, string][] = []
    const doors: DoorBook = {
      onions: () => [LEARNED_ONION, BUILTIN_ONION],
      webs: () => [LEARNED_WEB, BUILTIN_WEB],
      sequence: () => 1,
      learn: (document, from) => (learned.push([document, from]), true)
    }
    const { tor, counts } = fakeTor()
    const log: string[] = []
    const builds = createBuildsSource({
      http: client(options.lists ?? {}, directSeen),
      tor,
      webRefused: options.webRefused ?? null,
      doors,
      torHttp: () => client(options.lists ?? {}, seen),
      now: options.now,
      log: (line) => void log.push(line)
    })
    return { builds, seen, directSeen, learned, counts, log }
  }

  it('tries learned then built-in web addresses through Tor, the onions likewise, then the web addresses directly', async () => {
    const s = setupBook()
    const bases: string[] = []
    const result = await s.builds.run('job', async (route) => {
      bases.push(`${route.via} ${route.base}`)
      if (route.via !== 'web' || route.base !== BUILTIN_WEB) throw new Error(`${route.base} down`)
      return 'ok'
    })
    expect(result).toBe('ok')
    expect(bases).toEqual([
      `tor ${LEARNED_WEB}`,
      `tor ${BUILTIN_WEB}`,
      `tor ${LEARNED_ONION}`,
      `tor ${BUILTIN_ONION}`,
      `web ${LEARNED_WEB}`,
      `web ${BUILTIN_WEB}`
    ])
    expect(s.counts).toEqual({ acquired: 1, released: 1 })
  })

  it('stops at the first address that works', async () => {
    const s = setupBook()
    const bases: string[] = []
    await s.builds.run('job', async (route) => void bases.push(route.base))
    expect(bases).toEqual([LEARNED_WEB])
    expect(s.directSeen).toEqual([])
  })

  it('never contacts a web address directly when refused', async () => {
    const s = setupBook({ webRefused: 'not a packaged build' })
    const bases: string[] = []
    await expect(
      s.builds.run('job', async (route) => {
        bases.push(`${route.via} ${route.base}`)
        throw new Error('down')
      })
    ).rejects.toMatchObject({ code: 'NETWORK' })
    expect(bases).toEqual([`tor ${LEARNED_WEB}`, `tor ${BUILTIN_WEB}`, `tor ${LEARNED_ONION}`, `tor ${BUILTIN_ONION}`])
    expect(s.directSeen).toEqual([])
  })

  it('asks the address the job runs on for the door list and hands it to the book', async () => {
    const s = setupBook({ lists: { [`${LEARNED_WEB}/doors.json`]: 'LIST' } })
    await s.builds.run('job', async () => 'ok')
    expect(s.learned).toEqual([['LIST', LEARNED_WEB]])
  })

  it('logs an unreadable door list and still does the job', async () => {
    const s = setupBook()
    await expect(s.builds.run('job', async () => 'ok')).resolves.toBe('ok')
    expect(s.learned).toEqual([])
    expect(s.log).toContain(`door list from ${LEARNED_WEB} not read (Could not reach learned.example.org)`)
  })

  it('asks for the door list again only an hour after a good answer', async () => {
    let clock = 0
    const s = setupBook({ lists: { [`${LEARNED_WEB}/doors.json`]: 'LIST' }, now: () => clock })
    await s.builds.run('job', async () => 'ok')
    clock = DOORS_EVERY_MS - 1
    await s.builds.run('job', async () => 'ok')
    expect(s.learned).toHaveLength(1)
    clock = DOORS_EVERY_MS
    await s.builds.run('job', async () => 'ok')
    expect(s.learned).toHaveLength(2)
  })
})

describe('createBuildsSource with the builds service refused (BABIDIBOO_NO_BUILDS, e2e runs)', () => {
  it('contacts nothing, starts no Tor and fails every job at once, without a log line per job', async () => {
    const { tor, counts } = fakeTor()
    const s = setup({ tor, refused: 'BABIDIBOO_NO_BUILDS is set' })
    expect(await triedOn(s)).toEqual([])
    await expect(s.builds.run('recommended sites', async () => 'ok')).rejects.toMatchObject({
      code: 'NETWORK',
      message: expect.stringContaining('BABIDIBOO_NO_BUILDS is set')
    })
    expect(counts.acquired).toBe(0)
    expect(s.log).toEqual([])
  })
})

describe('buildsRefusal', () => {
  it('refuses the builds service only when BABIDIBOO_NO_BUILDS is set', () => {
    expect(buildsRefusal({})).toBeNull()
    expect(buildsRefusal({ BABIDIBOO_NO_WEB_DOOR: '1' })).toBeNull()
    expect(buildsRefusal({ BABIDIBOO_NO_BUILDS: '1' })).toBe('BABIDIBOO_NO_BUILDS is set')
  })
})

describe('webDoorRefusal', () => {
  it('opens the direct web address to a packaged build only, and never with BABIDIBOO_NO_WEB_DOOR set', () => {
    expect(webDoorRefusal(true, {})).toBeNull()
    expect(webDoorRefusal(false, {})).toBe('not a packaged build')
    expect(webDoorRefusal(false, { BABIDIBOO_NO_WEB_DOOR: '1' })).toBe('not a packaged build')
    expect(webDoorRefusal(true, { BABIDIBOO_NO_WEB_DOOR: '1' })).toBe('BABIDIBOO_NO_WEB_DOOR is set')
  })
})
