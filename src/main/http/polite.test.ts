import { describe, expect, it } from 'vitest'
import { replay } from '@test/helpers/http'
import { AppError } from '@shared/errors'
import { version } from '../../../package.json'
import { createPoliteClient, parseRetryAfter, USER_AGENT, type HttpResponse, type Transport } from './polite'

describe('USER_AGENT', () => {
  it('is the app name and its real version, with no address', () => {
    expect(USER_AGENT).toBe(`babidiboo/${version}`)
  })
})

/** Fake clock: sleep advances time instantly and records each wait. */
function clock(start = 1_000_000) {
  let t = start
  const waits: number[] = []
  return {
    now: () => t,
    sleep: async (ms: number) => {
      waits.push(ms)
      t += ms
    },
    waits
  }
}

const ok = (body = '{}'): HttpResponse => ({ status: 200, headers: {}, body: new TextEncoder().encode(body) })

describe('createPoliteClient', () => {
  it('sends the honest User-Agent on every request, overriding any caller value', async () => {
    const r = replay([{ url: 'https://api.example/a', body: {} }])
    const client = createPoliteClient({ transport: r.transport })
    await client.request({ url: 'https://api.example/a', headers: { 'user-agent': 'curl/8', 'x-key': 'k' } })
    expect(r.requests[0]!.headers).toEqual({ 'user-agent': USER_AGENT, 'x-key': 'k' })
  })

  it('runs one request at a time per host, in call order', async () => {
    const order: string[] = []
    let inFlight = 0
    let maxInFlight = 0
    const transport: Transport = async (req) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      order.push(`start ${req.url}`)
      await new Promise((resolve) => setImmediate(resolve))
      order.push(`end ${req.url}`)
      inFlight--
      return ok()
    }
    const client = createPoliteClient({ transport })
    await Promise.all([client.request({ url: 'https://a.example/1' }), client.request({ url: 'https://a.example/2' })])
    expect(maxInFlight).toBe(1)
    expect(order).toEqual(['start https://a.example/1', 'end https://a.example/1', 'start https://a.example/2', 'end https://a.example/2'])
  })

  it('lets different hosts proceed independently', async () => {
    let inFlight = 0
    let maxInFlight = 0
    const transport: Transport = async () => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      await new Promise((resolve) => setImmediate(resolve))
      inFlight--
      return ok()
    }
    const client = createPoliteClient({ transport })
    await Promise.all([client.request({ url: 'https://a.example/' }), client.request({ url: 'https://b.example/' })])
    expect(maxInFlight).toBe(2)
  })

  it('keeps the queue moving after a failed request', async () => {
    const r = replay([
      { url: 'https://a.example/1', fail: new Error('ECONNRESET') },
      { url: 'https://a.example/2', body: 'fine' }
    ])
    const client = createPoliteClient({ transport: r.transport })
    const first = client.request({ url: 'https://a.example/1' })
    const second = client.text({ url: 'https://a.example/2' })
    await expect(first).rejects.toMatchObject({ code: 'NETWORK' })
    await expect(second).resolves.toBe('fine')
  })

  it('ends a request under way when its signal aborts, as CANCELLED, not as a network failure', async () => {
    const left = new AbortController()
    const transport: Transport = (req) => {
      const { promise, reject } = Promise.withResolvers<HttpResponse>()
      req.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')))
      return promise
    }
    const client = createPoliteClient({ transport })
    const asked = client.request({ url: 'https://a.example/slow', signal: left.signal })
    left.abort()
    await expect(asked).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(client.request({ url: 'https://a.example/late', signal: left.signal })).rejects.toMatchObject({ code: 'CANCELLED' })
  })

  it('spaces requests to a host by its minimum interval', async () => {
    const c = clock()
    const r = replay([
      { url: 'https://music.example/1' },
      { url: 'https://music.example/2' }
    ])
    const client = createPoliteClient({ transport: r.transport, minIntervalMs: { 'music.example': 6000 }, ...c })
    await client.request({ url: 'https://music.example/1' })
    await c.sleep(1000)
    await client.request({ url: 'https://music.example/2' })
    expect(c.waits).toEqual([1000, 5000])
  })

  it('on 429 waits Retry-After seconds, then retries', async () => {
    const c = clock()
    const r = replay([
      { url: 'https://a.example/', status: 429, headers: { 'retry-after': '7' } },
      { url: 'https://a.example/', body: 'done' }
    ])
    const client = createPoliteClient({ transport: r.transport, ...c })
    await expect(client.text({ url: 'https://a.example/' })).resolves.toBe('done')
    expect(c.waits).toEqual([7000])
  })

  it('on 503 without Retry-After backs off exponentially, then gives up as SERVICE_BUSY', async () => {
    const c = clock()
    const busy = { url: 'https://a.example/', status: 503 }
    const r = replay([busy, busy, busy, busy])
    const client = createPoliteClient({ transport: r.transport, maxRetries: 3, baseDelayMs: 1000, ...c })
    const error = await client.request({ url: 'https://a.example/' }).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(AppError)
    expect((error as AppError).code).toBe('SERVICE_BUSY')
    expect(c.waits).toEqual([1000, 2000, 4000])
    r.assertDone()
  })

  it('a Retry-After shorter than the backoff never makes it retry sooner (MusicBrainz sends 0 with its 503s)', async () => {
    const c = clock()
    const busy = { url: 'https://a.example/', status: 503, headers: { 'retry-after': '0' } }
    const r = replay([busy, busy, { url: 'https://a.example/', body: 'done' }])
    const client = createPoliteClient({ transport: r.transport, baseDelayMs: 2000, ...c })
    await expect(client.text({ url: 'https://a.example/' })).resolves.toBe('done')
    expect(c.waits).toEqual([2000, 4000])
  })

  it('caps a huge Retry-After at maxDelayMs', async () => {
    const c = clock()
    const r = replay([
      { url: 'https://a.example/', status: 429, headers: { 'retry-after': '86400' } },
      { url: 'https://a.example/' }
    ])
    const client = createPoliteClient({ transport: r.transport, maxDelayMs: 60_000, ...c })
    await client.request({ url: 'https://a.example/' })
    expect(c.waits).toEqual([60_000])
  })

  it('json() parses 2xx, maps 404 to NOT_FOUND, other errors and bad JSON to NETWORK', async () => {
    const r = replay([
      { url: 'https://a.example/ok', body: { title: 'Dune' } },
      { url: 'https://a.example/missing', status: 404 },
      { url: 'https://a.example/broken', status: 500 },
      { url: 'https://a.example/garbled', body: '<html>' }
    ])
    const client = createPoliteClient({ transport: r.transport })
    await expect(client.json({ url: 'https://a.example/ok' })).resolves.toEqual({ title: 'Dune' })
    await expect(client.json({ url: 'https://a.example/missing' })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(client.json({ url: 'https://a.example/broken' })).rejects.toMatchObject({ code: 'NETWORK' })
    await expect(client.json({ url: 'https://a.example/garbled' })).rejects.toMatchObject({ code: 'NETWORK' })
    expect(r.requests[0]!.headers?.accept).toBe('application/json')
  })

  describe('a connection that failed', () => {
    /** What Node's fetch throws when the socket fails: "fetch failed" wrapping the error with the code. */
    const fetchFailed = (code: string) => new TypeError('fetch failed', { cause: Object.assign(new Error(code), { code }) })

    it('absorbs a blip: a GET whose connection reset once is sent again after a short wait', async () => {
      const c = clock()
      const r = replay([
        { url: 'https://a.example/1', fail: fetchFailed('ECONNRESET') },
        { url: 'https://a.example/1', body: 'fine' }
      ])
      const client = createPoliteClient({ transport: r.transport, ...c })
      await expect(client.text({ url: 'https://a.example/1' })).resolves.toBe('fine')
      expect(c.waits).toEqual([1000])
      r.assertDone()
    })

    it.each(['EPRIVATEDNS', 'ECONNREFUSED', 'ENETUNREACH', 'EAI_AGAIN'])('sends even a POST again when it never left the computer (%s)', async (code) => {
      const c = clock()
      const r = replay([
        { url: 'https://a.example/upload', method: 'POST', fail: fetchFailed(code) },
        { url: 'https://a.example/upload', method: 'POST', body: 'added' }
      ])
      const client = createPoliteClient({ transport: r.transport, ...c })
      await expect(client.text({ url: 'https://a.example/upload', method: 'POST', body: 'x' })).resolves.toBe('added')
      r.assertDone()
    })

    it('does not send a POST again once its connection dropped, unless the caller says it is safe twice', async () => {
      const c = clock()
      const r = replay([
        { url: 'https://a.example/order', method: 'POST', fail: fetchFailed('ECONNRESET') },
        { url: 'https://a.example/magnet', method: 'POST', fail: fetchFailed('ECONNRESET') },
        { url: 'https://a.example/magnet', method: 'POST', body: 'same torrent' }
      ])
      const client = createPoliteClient({ transport: r.transport, ...c })
      await expect(client.request({ url: 'https://a.example/order', method: 'POST' })).rejects.toMatchObject({ code: 'NETWORK' })
      await expect(client.text({ url: 'https://a.example/magnet', method: 'POST', idempotent: true })).resolves.toBe('same torrent')
      r.assertDone()
    })

    it('gives up with NETWORK after two retries (1 s, then 3 s), and never retries a name that does not exist', async () => {
      const c = clock()
      const r = replay([
        { url: 'https://a.example/1', fail: fetchFailed('EPRIVATEDNS') },
        { url: 'https://a.example/1', fail: fetchFailed('EPRIVATEDNS') },
        { url: 'https://a.example/1', fail: fetchFailed('EPRIVATEDNS') },
        { url: 'https://gone.example/1', fail: fetchFailed('ENOTFOUND') }
      ])
      const client = createPoliteClient({ transport: r.transport, ...c })
      const error = await client.request({ url: 'https://a.example/1' }).catch((e: AppError) => e)
      expect(error).toMatchObject({ code: 'NETWORK' })
      expect((error as AppError).cause).toBeInstanceOf(TypeError)
      expect(c.waits).toEqual([1000, 3000])
      await expect(client.request({ url: 'https://gone.example/1' })).rejects.toMatchObject({ code: 'NETWORK' })
      expect(c.waits).toEqual([1000, 3000])
      r.assertDone()
    })
  })
})

describe('parseRetryAfter', () => {
  it('reads seconds and HTTP dates, ignores junk', () => {
    const now = Date.parse('2026-10-20T10:00:00Z')
    expect(parseRetryAfter('120', now)).toBe(120_000)
    expect(parseRetryAfter('Tue, 20 Oct 2026 10:00:30 GMT', now)).toBe(30_000)
    expect(parseRetryAfter('Tue, 20 Oct 2026 09:00:00 GMT', now)).toBe(0)
    expect(parseRetryAfter('soon', now)).toBeNull()
    expect(parseRetryAfter(undefined, now)).toBeNull()
  })
})

describe('replay helper', () => {
  it('fails on an unscripted request and on unused steps', async () => {
    const r = replay([{ url: 'https://a.example/1' }, { url: 'https://a.example/2' }])
    await expect(r.transport({ url: 'https://a.example/other' })).rejects.toThrow(/Unexpected request/)
    expect(() => r.assertDone()).toThrow(/never made/)
  })
})
