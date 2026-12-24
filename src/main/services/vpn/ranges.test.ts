import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixture, replay, type ReplayStep } from '@test/helpers/http'
import { createPoliteClient } from '../../http/polite'
import { RANGE_SOURCES, REFRESH_EVERY_MS, RETRY_AFTER_FAILURE_MS, createRangeList } from './ranges'

const HOUR = 60 * 60 * 1000
let dir: string
const clock = { t: Date.parse('2026-03-01T12:00:00Z') }

beforeEach(async () => {
  dir = join(await mkdtemp(join(tmpdir(), 'vpn-ranges-')), 'vpn-ranges')
  clock.t = Date.parse('2026-03-01T12:00:00Z')
})
afterEach(() => rm(join(dir, '..'), { recursive: true, force: true }))

const answers = (): ReplayStep[] => RANGE_SOURCES.map((s) => ({ url: s.url, body: fixture('vpn', s.name) }))
const listOver = (steps: ReplayStep[]) => {
  const http = replay(steps)
  const list = createRangeList({ http: createPoliteClient({ transport: http.transport, sleep: async () => {} }), dir, now: () => clock.t, log: () => {} })
  return { http, list }
}

describe('the list of VPN ranges', () => {
  it('downloads the three lists one after the other and matches against all of them', async () => {
    const { http, list } = listOver(answers())
    const ranges = await list.ranges()
    http.assertDone()
    expect(http.requests.map((r) => r.url)).toEqual(RANGE_SOURCES.map((s) => s.url))
    expect(ranges?.has('2.58.241.67')).toBe(true)
    expect(ranges?.has('138.199.15.168')).toBe(true)
    expect(ranges?.has('2a03:1b20:1::5')).toBe(true)
    expect(ranges?.has('93.184.216.34')).toBe(false)
  })

  it('names the program in every request', async () => {
    const { http, list } = listOver(answers())
    await list.ranges()
    expect(http.requests.every((r) => r.headers?.['user-agent']?.startsWith('babidiboo/'))).toBe(true)
  })

  it('keeps a copy on disk', async () => {
    const { list } = listOver(answers())
    await list.ranges()
    expect(await readFile(join(dir, 'datacenter-ipv4.txt'), 'utf8')).toContain('138.199.8.0/21')
    expect(JSON.parse(await readFile(join(dir, 'fetched-at.json'), 'utf8'))).toEqual({ fetchedAt: clock.t })
  })

  it('does not download again within a day, even for a new list object (the app restarted)', async () => {
    const first = listOver(answers())
    await first.list.ranges()
    clock.t += REFRESH_EVERY_MS - HOUR
    const again = listOver([])
    const ranges = await again.list.ranges()
    expect(again.http.requests).toEqual([])
    expect(ranges?.has('185.213.154.68')).toBe(true)
  })

  it('downloads again once a day has passed', async () => {
    const first = listOver(answers())
    await first.list.ranges()
    clock.t += REFRESH_EVERY_MS
    const next = listOver(answers().map((s, i) => (i === 1 ? { ...s, body: '5.6.7.0/24\n' } : s)))
    const ranges = await next.list.ranges()
    next.http.assertDone()
    expect(ranges?.has('5.6.7.8')).toBe(true)
    expect(ranges?.has('138.199.15.168')).toBe(false)
    expect(JSON.parse(await readFile(join(dir, 'fetched-at.json'), 'utf8'))).toEqual({ fetchedAt: clock.t })
  })

  it('asks once a day: many checks in a row share one download', async () => {
    const { http, list } = listOver(answers())
    await Promise.all([list.ranges(), list.ranges(), list.ranges()])
    await list.ranges()
    expect(http.requests).toHaveLength(RANGE_SOURCES.length)
  })

  it('uses the copy on disk when the download fails (offline), and does not hammer the server meanwhile', async () => {
    await listOver(answers()).list.ranges()
    clock.t += 3 * REFRESH_EVERY_MS
    const offline = listOver([{ url: RANGE_SOURCES[0].url, fail: new Error('offline') }])
    const ranges = await offline.list.ranges()
    expect(ranges?.has('138.199.15.168')).toBe(true)
    clock.t += RETRY_AFTER_FAILURE_MS - HOUR / 2
    await offline.list.ranges()
    expect(offline.http.requests).toHaveLength(1)
    clock.t += HOUR
    const back = listOver(answers())
    await back.list.ranges()
    back.http.assertDone()
  })

  it('retries after the waiting time when it failed', async () => {
    const steps: ReplayStep[] = [{ url: RANGE_SOURCES[0].url, fail: new Error('offline') }, ...answers()]
    const { http, list } = listOver(steps)
    expect(await list.ranges()).toBeNull()
    clock.t += RETRY_AFTER_FAILURE_MS
    expect((await list.ranges())?.has('138.199.15.168')).toBe(true)
    http.assertDone()
  })

  it('has nothing to offer when there is no copy and no network', async () => {
    const { list } = listOver([{ url: RANGE_SOURCES[0].url, status: 404 }])
    expect(await list.ranges()).toBeNull()
  })

  it('does not take a half download for a copy: a failure on the last list leaves the old copy whole', async () => {
    await listOver(answers()).list.ranges()
    clock.t += REFRESH_EVERY_MS
    const steps = answers()
    steps[2] = { url: RANGE_SOURCES[2].url, status: 500 }
    const { list } = listOver(steps)
    const ranges = await list.ranges()
    expect(ranges?.has('138.199.15.168')).toBe(true)
    expect(JSON.parse(await readFile(join(dir, 'fetched-at.json'), 'utf8')).fetchedAt).toBe(clock.t - REFRESH_EVERY_MS)
  })

  it('treats a damaged stamp or missing list file as no copy', async () => {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'fetched-at.json'), '{"fetchedAt":"yesterday"}')
    await utimes(join(dir, 'fetched-at.json'), new Date(), new Date())
    const { list } = listOver(answers())
    expect((await list.ranges())?.has('2.58.241.67')).toBe(true)
  })
})
