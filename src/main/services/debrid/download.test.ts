import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bytes, fakeCdn, insertDownload, workDir } from '@test/helpers/debrid-harness'
import { createTestDb } from '@test/helpers/db'
import { MethodFailure } from '../downloads/types'
import { downloadFile, type DownloadOptions } from './download'
import { createLedger } from './ledger'

const URL_A = 'https://cdn.example.invalid/a.bin'

function setup() {
  const db = createTestDb()
  insertDownload(db)
  const store = createLedger(db).parts(1)
  const dir = workDir()
  return { db, store, dir, dest: join(dir, 'sub', 'a.bin') }
}

const options = (over: Partial<DownloadOptions> & Pick<DownloadOptions, 'fetch' | 'store'>): DownloadOptions => ({
  connections: 3,
  chunkBytes: 4096,
  retries: 3,
  hangMs: 60_000,
  sleep: async () => {},
  now: Date.now,
  onProgress: () => {},
  ...over
})

describe('downloadFile', () => {
  it('writes the whole file from several connections, then renames the partial copy', async () => {
    const { store, dest } = setup()
    const data = bytes(20_000)
    const cdn = fakeCdn({ [URL_A]: data })
    const progress: number[] = []
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store, onProgress: (done) => progress.push(done) }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    expect(existsSync(`${dest}.part`)).toBe(false)
    expect(store.load(dest)).toBeNull()
    // probe + ceil(20000 / 4096) = 5 ranged requests, each at most one chunk
    const ranged = cdn.requests.filter((r) => r.from !== 0 || r.to !== 0)
    expect(ranged).toHaveLength(5)
    expect(Math.max(...ranged.map((r) => r.to! - r.from! + 1))).toBeLessThanOrEqual(4096)
    expect(progress.at(-1)).toBe(20_000)
    expect([...progress].sort((a, b) => a - b)).toEqual(progress)
  })

  it('handles an empty file', async () => {
    const { store, dest } = setup()
    const cdn = fakeCdn({ [URL_A]: new Uint8Array() }, { ignoreRange: true })
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store }), new AbortController().signal)
    expect(statSync(dest).size).toBe(0)
  })

  it('resumes from the saved ranges and asks only for the missing bytes', async () => {
    const { store, dest } = setup()
    const data = bytes(20_000, 3)
    // A previous run wrote [0, 8000) and [12000, 14000) before it stopped.
    const part = new Uint8Array(20_000)
    part.set(data.subarray(0, 8000), 0)
    part.set(data.subarray(12_000, 14_000), 12_000)
    mkdirSync(join(dest, '..'), { recursive: true })
    writeFileSync(`${dest}.part`, part)
    store.save(dest, { url: 'https://old.example.invalid/expired', totalBytes: 20_000, ranges: [[0, 8000], [12_000, 14_000]] })
    const cdn = fakeCdn({ [URL_A]: data })
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    const asked = cdn.requests.filter((r) => !(r.from === 0 && r.to === 0)).map((r) => [r.from, r.to])
    for (const [from, to] of asked) {
      const overlapsDone = from! < 8000 || (to! >= 12_000 && from! < 14_000)
      expect(overlapsDone, `requested [${from}, ${to}]`).toBe(false)
    }
    expect(asked.reduce((sum, [f, t]) => sum + t! - f! + 1, 0)).toBe(20_000 - 8000 - 2000)
  })

  it('starts over when the saved ranges belong to a file of a different size', async () => {
    const { store, dest } = setup()
    const data = bytes(9000)
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(`${dest}.part`, new Uint8Array(5))
    store.save(dest, { url: URL_A, totalBytes: 5, ranges: [[0, 5]] })
    const cdn = fakeCdn({ [URL_A]: data })
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
  })

  it('carries on after a connection drops mid-body, from where it stopped', async () => {
    const { store, dest } = setup()
    const data = bytes(10_000)
    const cdn = fakeCdn({ [URL_A]: data }, { dropAt: (_u, n) => (n === 1 ? 1500 : undefined) })
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store, connections: 1, chunkBytes: 10_000 }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    const second = cdn.requests[2]!
    expect(second.from).toBe(1500)
  })

  it('drops a connection that goes silent mid-body and asks again from where it stopped', async () => {
    const { store, dest } = setup()
    const data = bytes(10_000)
    const cdn = fakeCdn({ [URL_A]: data }, { hangAt: (_u, n) => (n === 1 ? 6000 : undefined) })
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store, connections: 1, chunkBytes: 10_000, hangMs: 20 }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    expect(cdn.requests[2]!.from).toBe(6000)
  })

  it('gives up with a network failure when the server keeps going silent without sending anything', async () => {
    const { store, dest } = setup()
    const cdn = fakeCdn({ [URL_A]: bytes(5000) }, { hangAt: (_u, n) => (n >= 1 ? 0 : undefined) })
    const error = await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store, connections: 1, chunkBytes: 5000, hangMs: 20 }), new AbortController().signal).catch((e) => e)
    expect((error as MethodFailure).code).toBe('network')
    expect(cdn.requests).toHaveLength(5) // the probe, then the first try and three more
  })

  it('gives up with a network failure when the connection keeps dropping without progress', async () => {
    const { store, dest } = setup()
    const cdn = fakeCdn({ [URL_A]: bytes(5000) }, { dropAt: (_u, n) => (n >= 1 ? 0 : undefined) })
    const error = await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store, connections: 1, chunkBytes: 5000 }), new AbortController().signal).catch((e) => e)
    expect(error).toBeInstanceOf(MethodFailure)
    expect((error as MethodFailure).code).toBe('network')
  })

  it('retries a busy server (429 with Retry-After) and then succeeds', async () => {
    const { store, dest } = setup()
    const data = bytes(3000)
    const waits: number[] = []
    const cdn = fakeCdn({ [URL_A]: data }, { statusAt: (_u, n) => (n === 1 ? 429 : undefined) })
    await downloadFile(
      URL_A,
      dest,
      options({ fetch: cdn.fetch, store, connections: 1, sleep: async (ms) => void waits.push(ms) }),
      new AbortController().signal
    )
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    expect(waits).toHaveLength(1)
  })

  it.each([401, 403, 404, 410])('maps HTTP %i on the link to serviceRefused', async (status) => {
    const { store, dest } = setup()
    const cdn = fakeCdn({ [URL_A]: bytes(10) }, { statusAt: () => status })
    const error = await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store }), new AbortController().signal).catch((e) => e)
    expect((error as MethodFailure).code).toBe('serviceRefused')
    expect(cdn.requests).toHaveLength(1)
  })

  it('falls back to one plain stream when the server ignores Range, and does not save ranges', async () => {
    const { store, dest } = setup()
    const data = bytes(12_000)
    const cdn = fakeCdn({ [URL_A]: data }, { ignoreRange: true })
    await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    expect(store.load(dest)).toBeNull()
  })

  it('takes the whole file from a server that refuses a part of it (416)', async () => {
    const { store, dest } = setup()
    const data = bytes(12_000)
    const cdn = fakeCdn({ [URL_A]: data })
    const fetch: DownloadOptions['fetch'] = async (url, init) => (init.headers.range ? new Response('no', { status: 416 }) : cdn.fetch(url, init))
    await downloadFile(URL_A, dest, options({ fetch, store }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
  })

  it('stops on abort, keeps the partial file and its ranges, and a later run finishes it', async () => {
    const { store, dest } = setup()
    const data = bytes(40_000, 9)
    const controller = new AbortController()
    let served = 0
    const cdn = fakeCdn(
      { [URL_A]: data },
      {
        onRequest: (r) => {
          if (r.from !== 0 || r.to !== 0) {
            served++
            if (served === 4) controller.abort()
          }
        }
      }
    )
    const error = await downloadFile(URL_A, dest, options({ fetch: cdn.fetch, store, connections: 2, chunkBytes: 4096 }), controller.signal).catch((e) => e)
    expect((error as Error).name).toBe('AbortError')
    expect(existsSync(dest)).toBe(false)
    const saved = store.load(dest)
    expect(saved?.totalBytes).toBe(40_000)
    expect(saved!.ranges.length).toBeGreaterThan(0)

    const again = fakeCdn({ [URL_A]: data })
    await downloadFile(URL_A, dest, options({ fetch: again.fetch, store }), new AbortController().signal)
    expect(Buffer.compare(readFileSync(dest), data)).toBe(0)
    const fetchedAgain = again.requests.filter((r) => !(r.from === 0 && r.to === 0)).reduce((sum, r) => sum + r.to! - r.from! + 1, 0)
    expect(fetchedAgain).toBeLessThan(40_000)
  })
})
