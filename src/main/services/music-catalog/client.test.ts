import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import { USER_AGENT, createPoliteClient } from '../../http/polite'
import { openDatabase } from '../../db/database'
import { CACHE_TTL_MS, createHttpCache } from './cache'
import { BUSY_PATIENCE_MS, GLOBAL_WAIT_MS, createMusicHttp, withInit } from './client'
import { createPacer } from './pacer'
import { fakeClock, router, type FakeClock, type Route } from '@test/helpers/music'

function setup(routes: Route[] | ((clock: FakeClock) => Route[]), random: () => number = () => 0.5) {
  const clock = fakeClock()
  const { transport, log } = router(typeof routes === 'function' ? routes(clock) : routes, clock)
  const busy: boolean[] = []
  const http = createMusicHttp({
    http: createPoliteClient({ transport, now: clock.now, sleep: clock.sleep }),
    cache: createHttpCache(() => openDatabase(':memory:'), clock.now),
    pacer: createPacer({ now: clock.now, sleep: clock.sleep }),
    now: clock.now,
    onBusy: (b) => void busy.push(b),
    random
  })
  return { http, log, clock, busy }
}

describe('music http', () => {
  it('asks once and answers the second time from disk, until the day is over', async () => {
    const { http, log, clock } = setup([{ match: 'musicbrainz.org', body: { n: 1 } }])
    expect(await http.jsonWithSource('https://musicbrainz.org/ws/2/x')).toEqual({ data: { n: 1 }, cached: false })
    expect(await http.jsonWithSource('https://musicbrainz.org/ws/2/x')).toEqual({ data: { n: 1 }, cached: true })
    expect(log).toHaveLength(1)
    clock.advance(CACHE_TTL_MS)
    expect((await http.jsonWithSource('https://musicbrainz.org/ws/2/x')).cached).toBe(false)
    expect(log).toHaveLength(2)
  })

  it('does not keep a web page that came where JSON was due (a browser check) for a day', async () => {
    const { http, log } = setup([{ match: 'listenbrainz.org', replies: [{ headers: { 'content-type': 'text/html' }, body: '<html>Verifying your browser</html>' }, { headers: { 'content-type': 'application/json' }, body: { ok: true } }] }])
    await expect(http.json('https://api.listenbrainz.org/1/x')).rejects.toMatchObject({ code: 'NETWORK' })
    expect(await http.json('https://api.listenbrainz.org/1/x')).toEqual({ ok: true })
    expect(log).toHaveLength(2)
  })

  it('shares one request between callers asking the same thing at once', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', body: { n: 1 } }])
    const [a, b] = await Promise.all([http.json('https://musicbrainz.org/ws/2/x'), http.json('https://musicbrainz.org/ws/2/x')])
    expect(a).toEqual(b)
    expect(log).toHaveLength(1)
  })

  it('a page joining a request still in line keeps the page\'s place, not the lower one of who asked first', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', body: { ok: 1 } }])
    const url = (name: string) => `https://musicbrainz.org/ws/2/${name}`
    await Promise.all([
      http.json(url('running')),
      http.json(url('artist'), { priority: -1 }),
      http.json(url('background'), { priority: 0 }),
      http.json(url('artist'), { priority: 1 })
    ])
    expect(log.map((l) => l.url.split('/').at(-1))).toEqual(['running', 'artist', 'background'])
  })

  it('caches a definite 404 as "not there" (null) and does not ask again', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', status: 404, body: { error: 'Not Found' } }])
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toBeNull()
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toBeNull()
    expect(log).toHaveLength(1)
  })

  it('treats server trouble as an error and never caches it', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', replies: [{ status: 500 }, { body: { ok: true } }] }])
    await expect(http.json('https://musicbrainz.org/ws/2/x')).rejects.toMatchObject({ code: 'NETWORK' })
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: true })
    expect(log).toHaveLength(2)
  })

  it('rejects an unreadable answer', async () => {
    const { http } = setup([{ match: 'musicbrainz.org', body: '<html>' }])
    await expect(http.json('https://musicbrainz.org/ws/2/x')).rejects.toBeInstanceOf(AppError)
  })

  it('backs off on 429 through the polite client and then succeeds', async () => {
    const { http, log, clock } = setup([{ match: 'musicbrainz.org', replies: [{ status: 429, headers: { 'retry-after': '7' } }, { body: { ok: 1 } }] }])
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: 1 })
    expect(log).toHaveLength(2)
    expect(clock.waits).toContain(7000)
  })

  it('waits out MusicBrainz busy answers ("Retry-After: 0"), a little longer each time, and says so', async () => {
    const { http, log, busy } = setup([{ match: 'musicbrainz.org', replies: [{ status: 503, headers: { 'retry-after': '0' } }, { status: 503, headers: { 'retry-after': '0' } }, { body: { ok: 1 } }] }])
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: 1 })
    expect(log).toHaveLength(3)
    expect(log[1]!.at - log[0]!.at).toBeGreaterThanOrEqual(1000)
    expect(log[1]!.at - log[0]!.at).toBeLessThan(2000)
    expect(log[2]!.at - log[1]!.at).toBeGreaterThanOrEqual(2000)
    expect(busy).toEqual([true, true, false])
  })

  it('holds every MusicBrainz request during a busy pause, not just the refused one', async () => {
    const { http, log } = setup([
      { match: 'ws/2/a', replies: [{ status: 503 }, { body: {} }] },
      { match: 'ws/2/b', body: {} }
    ])
    await Promise.all([http.json('https://musicbrainz.org/ws/2/a'), http.json('https://musicbrainz.org/ws/2/b')])
    expect(log.map((l) => l.url.split('/').pop())).toEqual(['a', 'b', 'a'])
    expect(log[1]!.at - log[0]!.at).toBeGreaterThanOrEqual(1000)
  })

  // MusicBrainz's global limit: everyone's traffic, "X-RateLimit-Zone: global", the window ends at X-RateLimit-Reset.
  const globalBusy = (resetAt: number) => ({ status: 503, headers: { 'retry-after': '0', 'x-ratelimit-zone': 'global', 'x-ratelimit-reset': String(Math.floor(resetAt / 1000)) } })
  const gaps = (log: { at: number }[]) => log.slice(1).map((l, i) => l.at - log[i]!.at)

  it('asks again when the global busy window ends, a little longer each time, within bounds', async () => {
    const { http, log } = setup((clock) => {
      const ended = clock.now() - 5000
      return [{ match: 'musicbrainz.org', replies: [globalBusy(ended), globalBusy(ended), globalBusy(ended), globalBusy(ended), globalBusy(ended), { body: { ok: 1 } }] }]
    })
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: 1 })
    // The window already ended: 1, 2, 4, 8 s, then the bound, each plus a quarter (half the random half).
    expect(gaps(log)).toEqual([1250, 2500, 5000, 10_000, GLOBAL_WAIT_MS.max * 1.25])
  })

  it('treats the overloaded search servers ("search-shed") as a shared window too, never past the bound', async () => {
    const shed = { status: 503, headers: { 'retry-after': '1', 'x-ratelimit-zone': 'search', 'x-ratelimit-who': 'search-shed' } }
    const { http, log } = setup([{ match: 'musicbrainz.org', replies: [shed, shed, shed, shed, shed, shed, shed, { body: { ok: 1 } }] }])
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: 1 })
    expect(Math.max(...gaps(log))).toBe(GLOBAL_WAIT_MS.max * 1.25)
  })

  it('never asks again at a fixed rhythm: the waits at the bound differ by up to half of it', async () => {
    let n = 0
    const { http, log } = setup(
      (clock) => [{ match: 'musicbrainz.org', replies: [...Array(8).fill(globalBusy(clock.now() - 5000)), { body: { ok: 1 } }] }],
      () => (n++ % 2 ? 1 : 0)
    )
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: 1 })
    expect(gaps(log).slice(-4)).toEqual([GLOBAL_WAIT_MS.max, GLOBAL_WAIT_MS.max * 1.5, GLOBAL_WAIT_MS.max, GLOBAL_WAIT_MS.max * 1.5])
  })

  it('waits for the end of the global window the answer names, within bounds', async () => {
    const { http, log } = setup((clock) => {
      const soon = Math.ceil(clock.now() / 1000) * 1000 + 3000
      return [{ match: 'musicbrainz.org', replies: [globalBusy(soon), globalBusy(soon + 60_000), { body: { ok: 1 } }] }]
    })
    const start = Date.now()
    expect(await http.json('https://musicbrainz.org/ws/2/x')).toEqual({ ok: 1 })
    const [first, second] = gaps(log)
    expect(first).toBeGreaterThanOrEqual(3000 * 1.25)
    expect(first).toBeLessThanOrEqual(4000 * 1.25)
    expect(second).toBe(GLOBAL_WAIT_MS.max * 1.25)
    expect(Date.now() - start).toBeLessThan(1000)
  })

  it('gives up with SERVICE_BUSY when MusicBrainz stays busy past its patience', async () => {
    const { http, log, clock } = setup([{ match: 'musicbrainz.org', status: 503 }])
    const start = clock.now()
    await expect(http.json('https://musicbrainz.org/ws/2/x')).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
    expect(clock.now() - start).toBeGreaterThanOrEqual(BUSY_PATIENCE_MS - 30_000)
    expect(log.length).toBeLessThan(20)
  })

  it('gives up with SERVICE_BUSY after the polite tries on other hosts', async () => {
    const { http } = setup([{ match: 'listenbrainz.org', status: 503 }])
    await expect(http.json('https://api.listenbrainz.org/1/x')).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
  })

  it('drops a request still waiting in line when its page is left', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', body: {} }])
    const left = new AbortController()
    const first = http.json('https://musicbrainz.org/ws/2/a')
    const second = withInit(http, { signal: left.signal }).json('https://musicbrainz.org/ws/2/b')
    left.abort()
    await expect(second).rejects.toMatchObject({ code: 'CANCELLED' })
    await first
    expect(log.map((l) => l.url.split('/').pop())).toEqual(['a'])
  })

  it('asks again for a caller that joined a request whose page was left', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', body: { ok: 1 } }])
    const left = new AbortController()
    const first = http.json('https://musicbrainz.org/ws/2/a')
    const dropped = withInit(http, { signal: left.signal }).json('https://musicbrainz.org/ws/2/b')
    const joined = http.json('https://musicbrainz.org/ws/2/b')
    left.abort()
    await expect(dropped).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(await joined).toEqual({ ok: 1 })
    await first
    expect(log.map((l) => l.url.split('/').pop())).toEqual(['a', 'b'])
  })

  it('sends JSON bodies with the body as part of the cache key', async () => {
    const { http, log } = setup([{ match: 'listenbrainz.org', body: [] }])
    await http.json('https://api.listenbrainz.org/1/popularity/artist', { method: 'POST', body: '{"artist_mbids":["a"]}' })
    await http.json('https://api.listenbrainz.org/1/popularity/artist', { method: 'POST', body: '{"artist_mbids":["b"]}' })
    await http.json('https://api.listenbrainz.org/1/popularity/artist', { method: 'POST', body: '{"artist_mbids":["a"]}' })
    expect(log.map((l) => l.body)).toEqual(['{"artist_mbids":["a"]}', '{"artist_mbids":["b"]}'])
  })

  it('identifies itself honestly, one request at a time per host, at the pace of the service', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', body: {} }, { match: 'listenbrainz.org', body: {} }])
    await Promise.all([1, 2, 3].map((i) => http.json(`https://musicbrainz.org/ws/2/x${i}`)))
    await http.json('https://api.listenbrainz.org/1/y')
    const mb = log.filter((l) => l.host === 'musicbrainz.org').map((l) => l.at)
    // MusicBrainz asks for at most one request a second; we leave a full second.
    expect(mb[1]! - mb[0]!).toBeGreaterThanOrEqual(1000)
    expect(mb[2]! - mb[1]!).toBeGreaterThanOrEqual(1000)
    expect(USER_AGENT).toMatch(/babidiboo/)
  })

  it('waits for the reset when ListenBrainz says the window is used up', async () => {
    const { http, log } = setup([{ match: 'listenbrainz.org', replies: [{ headers: { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset-in': '10' }, body: {} }, { body: {} }] }])
    await http.json('https://api.listenbrainz.org/1/a')
    await http.json('https://api.listenbrainz.org/1/b')
    expect(log[1]!.at - log[0]!.at).toBeGreaterThanOrEqual(11_000)
  })

  it('uses the given cache key instead of an address that holds a secret', async () => {
    const { http, log } = setup([{ match: 'fanart.tv', body: {} }])
    await http.json('https://webservice.fanart.tv/v3/music/x?api_key=SECRET', { cacheKey: 'GET fanart x' })
    await http.json('https://webservice.fanart.tv/v3/music/x?api_key=OTHER', { cacheKey: 'GET fanart x' })
    expect(log).toHaveLength(1)
  })

  it('lets what the user waits on go ahead of background requests still queued for the same host', async () => {
    const { http, log } = setup([{ match: 'musicbrainz.org', body: {} }])
    const asked = withInit(http, { priority: 1 })
    const urls = ['a', 'b'].map((n) => `https://musicbrainz.org/ws/2/${n}`)
    await Promise.all([http.json(urls[0]!), http.json(urls[1]!), asked.json('https://musicbrainz.org/ws/2/search')])
    expect(log.map((l) => l.url.split('/').pop())).toEqual(['a', 'search', 'b'])
  })
})
