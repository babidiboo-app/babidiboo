import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { defaultSettings } from '@shared/types'
import { fixture, replay, type ReplayStep } from '@test/helpers/http'
import { createPoliteClient, type Transport } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import { IP_ECHO_URL, createVpnGuard } from './index'
import { RANGE_SOURCES } from './ranges'

let dir: string
const settings = defaultSettings({ movies: '/m', tv: '/t', music: '/u', books: '/b' })
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'vpn-guard-'))
  settings.torrent = { vpnWarning: true }
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const lists = (): ReplayStep[] => RANGE_SOURCES.map((s) => ({ url: s.url, body: fixture('vpn', s.name) }))

/** A guard whose address lookup answers `ip` (or fails with `error`), counting the lookups. */
function guard(echo: { ip?: string; error?: Error; status?: number }, steps: ReplayStep[] = lists()) {
  const http = replay(steps)
  const lookups: string[] = []
  const transport: Transport = async (request) => {
    lookups.push(request.url)
    expect(request.url).toBe(IP_ECHO_URL)
    if (echo.error) throw echo.error
    return { status: echo.status ?? 200, headers: {}, body: new TextEncoder().encode(echo.ip ?? '') }
  }
  const deps = {
    settings: { get: () => settings },
    http: createPoliteClient({ transport: http.transport, sleep: async () => {} }),
    paths: { userData: dir, seeding: '', bin: '' }
  } as unknown as ServiceDeps
  return { guard: createVpnGuard(deps, { transport, log: () => {} }), http, lookups }
}

describe('the VPN check before a direct torrent', () => {
  it('does not warn when the address is in the list', async () => {
    expect(await guard({ ip: '138.199.15.168\n' }).guard.shouldWarn()).toBe(false)
    expect(await guard({ ip: '185.213.154.68' }).guard.shouldWarn()).toBe(false)
    expect(await guard({ ip: '2a03:1b20:1::5' }).guard.shouldWarn()).toBe(false)
  })

  it('warns when the address is not in the list', async () => {
    expect(await guard({ ip: '93.184.216.34' }).guard.shouldWarn()).toBe(true)
    expect(await guard({ ip: '2001:db8:ffff::1' }).guard.shouldWarn()).toBe(true)
  })

  it('warns, rather than guesses, when the address cannot be found out', async () => {
    expect(await guard({ error: new Error('offline') }, []).guard.shouldWarn()).toBe(true)
    expect(await guard({ status: 500 }, []).guard.shouldWarn()).toBe(true)
    expect(await guard({ ip: '<html>blocked</html>' }, []).guard.shouldWarn()).toBe(true)
  })

  it('warns when there is no list at all', async () => {
    expect(await guard({ ip: '138.199.15.168' }, [{ url: RANGE_SOURCES[0].url, fail: new Error('offline') }]).guard.shouldWarn()).toBe(true)
  })

  it('uses the list on disk when offline', async () => {
    const online = guard({ ip: '138.199.15.168' })
    expect(await online.guard.shouldWarn()).toBe(false)
    const offline = guard({ ip: '138.199.15.168' }, [])
    expect(await offline.guard.shouldWarn()).toBe(false)
    expect(offline.http.requests).toEqual([])
  })

  it('asks nothing, anywhere, when the warning is off', async () => {
    settings.torrent.vpnWarning = false
    const { guard: g, http, lookups } = guard({ ip: '93.184.216.34' }, [])
    expect(await g.shouldWarn()).toBe(false)
    expect(lookups).toEqual([])
    expect(http.requests).toEqual([])
  })

  it('never sends the address to the list server: the lists are plain downloads', async () => {
    const { guard: g, http } = guard({ ip: '93.184.216.34' })
    await g.shouldWarn()
    expect(http.requests.map((r) => r.url)).toEqual(RANGE_SOURCES.map((s) => s.url))
    expect(http.requests.some((r) => r.url.includes('93.184.216.34'))).toBe(false)
  })
})
