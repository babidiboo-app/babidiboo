import { mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { replay, type ReplayStep } from '@test/helpers/http'
import { AppError } from '@shared/errors'
import { createPoliteClient } from '../http/polite'
import { createCachedImageSource, createImageHandler, DROPPED_PICTURE, sniffImageType } from './protocol'

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3])
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 9])
const DAY = 24 * 60 * 60 * 1000

describe('createImageHandler', () => {
  const ok = async () => new Response('pic')
  const handler = createImageHandler({
    tmdb: async (path) => (path === 'w342/a.jpg' ? new Response('pic') : path === 'boom' ? Promise.reject(new Error('x')) : path === 'left' ? Promise.reject(new AppError('CANCELLED', 'page left')) : null),
    other: ok
  })
  const call = (url: string) => handler(new Request(url))

  it('answers from the source named by the host', async () => {
    const res = await call('babi-img://tmdb/w342/a.jpg')
    expect(res.status).toBe(200)
    expect(await res.text()).toBe('pic')
  })

  it('answers 404 for a missing picture, an unknown source or an empty path', async () => {
    expect((await call('babi-img://tmdb/w342/nope.jpg')).status).toBe(404)
    expect((await call('babi-img://unknown/w342/a.jpg')).status).toBe(404)
    expect((await call('babi-img://tmdb/')).status).toBe(404)
    expect((await call('babi-img://constructor/x')).status).toBe(404)
  })

  it('refuses paths that climb out', async () => {
    expect((await call('babi-img://other/a%2F..%2Fb')).status).toBe(404)
  })

  it('answers 404 for a path that is not valid percent-encoding', async () => {
    expect((await call('babi-img://tmdb/%E0%A4%A')).status).toBe(404)
  })

  it('answers 502 when the source fails', async () => {
    expect((await call('babi-img://tmdb/boom')).status).toBe(502)
  })
  it('answers the unstored 1×1 marker when the picture was dropped because its page was left', async () => {
    const res = await call('babi-img://tmdb/left')
    expect(res.status).toBe(200)
    expect(res.headers.get('cache-control')).toBe('no-store')
    const gif = new Uint8Array(await res.arrayBuffer())
    expect(gif).toEqual(DROPPED_PICTURE)
    expect(sniffImageType(gif)).toBe('image/gif')
    // GIF logical screen: width and height, little-endian, right after the 6-byte signature.
    const screen = new DataView(gif.buffer, gif.byteOffset)
    expect([screen.getUint16(6, true), screen.getUint16(8, true)]).toEqual([1, 1])
  })

  it('reads only the path: a box asking again with ?again=N gets the same picture', async () => {
    expect(await (await call('babi-img://tmdb/w342/a.jpg?again=1')).text()).toBe('pic')
  })
})

describe('sniffImageType', () => {
  it('knows pictures by their first bytes', () => {
    expect(sniffImageType(JPEG)).toBe('image/jpeg')
    expect(sniffImageType(PNG)).toBe('image/png')
    expect(sniffImageType(new TextEncoder().encode('GIF89a'))).toBe('image/gif')
    expect(sniffImageType(new TextEncoder().encode('RIFF\0\0\0\0WEBPVP8 '))).toBe('image/webp')
    expect(sniffImageType(new TextEncoder().encode('<html>'))).toBe('application/octet-stream')
  })
})

describe('createCachedImageSource', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'babi-img-'))
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true })
  })

  function build(steps: ReplayStep[], options: { ttlMs?: number; resolve?: (path: string) => string | null } = {}) {
    const script = replay(steps)
    const http = createPoliteClient({ transport: script.transport, sleep: async () => {}, baseDelayMs: 1, maxRetries: 1 })
    const source = createCachedImageSource({
      http,
      dir: join(dir, 'sub', 'cache'),
      resolve: options.resolve ?? ((path) => `https://img.example/${path}`),
      ttlMs: options.ttlMs ?? DAY
    })
    return { source, script }
  }

  /** Makes every cached file look `ageMs` old. */
  async function age(ageMs: number) {
    const folder = join(dir, 'sub', 'cache')
    const when = new Date(Date.now() - ageMs)
    for (const name of await readdir(folder)) await utimes(join(folder, name), when, when)
  }

  it('fetches a picture once, types it by its bytes, and serves it from disk afterwards', async () => {
    const { source, script } = build([{ url: 'https://img.example/a/b.jpg', body: JPEG, headers: { 'content-type': 'text/plain' } }])
    const first = await source('a/b.jpg')
    expect(first?.headers.get('content-type')).toBe('image/jpeg')
    expect(new Uint8Array(await first!.arrayBuffer())).toEqual(JPEG)
    const second = await source('a/b.jpg')
    expect(new Uint8Array(await second!.arrayBuffer())).toEqual(JPEG)
    expect(script.requests).toHaveLength(1)
    script.assertDone()
  })

  it('keeps pictures of different paths apart', async () => {
    const { source } = build([
      { url: 'https://img.example/one', body: JPEG },
      { url: 'https://img.example/two', body: PNG }
    ])
    expect((await source('one'))?.headers.get('content-type')).toBe('image/jpeg')
    expect((await source('two'))?.headers.get('content-type')).toBe('image/png')
    expect((await source('one'))?.headers.get('content-type')).toBe('image/jpeg')
  })

  it('shares one download between simultaneous requests for the same picture', async () => {
    const { source, script } = build([{ url: /img.example/, body: JPEG }])
    const [a, b] = await Promise.all([source('x.jpg'), source('x.jpg')])
    expect(new Uint8Array(await a!.arrayBuffer())).toEqual(JPEG)
    expect(new Uint8Array(await b!.arrayBuffer())).toEqual(JPEG)
    expect(script.requests).toHaveLength(1)
  })

  it('fetches again once the cached picture is older than the ttl', async () => {
    const { source, script } = build([
      { url: /x/, body: JPEG },
      { url: /x/, body: PNG }
    ])
    await source('x')
    await age(2 * DAY)
    expect((await source('x'))?.headers.get('content-type')).toBe('image/png')
    expect(script.requests).toHaveLength(2)
  })

  it('serves the old picture when it is stale and the host cannot be reached', async () => {
    const { source } = build([
      { url: /x/, body: JPEG },
      { url: /x/, fail: new Error('offline') }
    ])
    await source('x')
    await age(2 * DAY)
    expect((await source('x'))?.headers.get('content-type')).toBe('image/jpeg')
  })

  it('serves the old picture when it is stale and the host answers an error', async () => {
    const { source } = build([
      { url: /x/, body: JPEG },
      { url: /x/, status: 500 }
    ])
    await source('x')
    await age(2 * DAY)
    expect((await source('x'))?.headers.get('content-type')).toBe('image/jpeg')
  })

  it('has no picture (null) when the host says 404, and remembers nothing', async () => {
    const { source, script } = build([
      { url: /x/, status: 404 },
      { url: /x/, body: JPEG }
    ])
    expect(await source('x')).toBeNull()
    expect((await source('x'))?.headers.get('content-type')).toBe('image/jpeg')
    expect(script.requests).toHaveLength(2)
  })

  it('fails when there is nothing cached and the host errors', async () => {
    const { source } = build([{ url: /x/, status: 500 }])
    await expect(source('x')).rejects.toThrow()
  })

  it('fails on an empty answer instead of caching a blank picture', async () => {
    const { source } = build([{ url: /x/, status: 200, body: new Uint8Array() }, { url: /x/, body: JPEG }])
    await expect(source('x')).rejects.toThrow()
    expect(await source('x')).not.toBeNull()
  })

  it('does not ask the network for a path its source does not serve', async () => {
    const { source, script } = build([], { resolve: () => null })
    expect(await source('../../etc/passwd')).toBeNull()
    expect(script.requests).toHaveLength(0)
  })

  it('keeps file names inside the cache folder whatever the path says', async () => {
    const { source } = build([{ url: /passwd/, body: JPEG }])
    await source('../../../etc/passwd')
    expect(await readdir(dir)).toEqual(['sub'])
    expect((await readdir(join(dir, 'sub', 'cache'))).every((name) => /^[0-9a-f]{64}$/.test(name))).toBe(true)
  })

  it('refetches rather than serving a corrupt half-written leftover', async () => {
    const { source } = build([{ url: /x/, body: JPEG }])
    await source('x')
    const folder = join(dir, 'sub', 'cache')
    // A crashed write leaves only a temp file; it must not be taken for a picture.
    await writeFile(join(folder, 'leftover.tmp'), 'junk')
    expect((await source('x'))?.status).toBe(200)
  })
})
