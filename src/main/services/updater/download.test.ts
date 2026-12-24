import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPoliteClient } from '../../http/polite'
import { replay, type Replay, type ReplayStep } from '@test/helpers/http'
import { CHUNK_BYTES, DOWNLOAD_ATTEMPTS, FIRST_CHUNK_BYTES, downloadVerified, dropOtherPartials, parseContentRange, partialPath } from './download'

const URL_ = 'https://builds.example/app.zip'
const bytes = randomBytes(2500)
const sha512 = createHash('sha512').update(bytes).digest('base64')
let dir: string
let dest: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'babidiboo-dl-'))
  dest = join(dir, 'nested', 'app.zip')
})
afterEach(() => rm(dir, { recursive: true, force: true }))

const slice = (from: number, to: number, total = bytes.length): ReplayStep => ({
  url: URL_,
  status: 206,
  headers: { 'content-range': `bytes ${from}-${to - 1}/${total}` },
  body: bytes.subarray(from, to)
})

function run(steps: ReplayStep[], over: Partial<Parameters<typeof downloadVerified>[0]> = {}) {
  const transport = replay(steps)
  const progress: number[] = []
  const done = downloadVerified({
    http: createPoliteClient({ transport: transport.transport, sleep: async () => {} }),
    url: URL_,
    dest,
    size: bytes.length,
    sha512,
    chunkBytes: 1000,
    onProgress: (f) => progress.push(f),
    sleep: async () => {},
    ...over
  })
  return { transport, progress, done }
}

describe('parseContentRange', () => {
  it('reads a byte range', () => expect(parseContentRange('bytes 0-99/250')).toEqual({ start: 0, end: 99, total: 250 }))
  it.each([undefined, '', 'bytes */250', 'items 0-1/2', 'bytes 5-1'])('returns null for %j', (v) => expect(parseContentRange(v)).toBeNull())
})

describe('downloadVerified', () => {
  it('fetches the file in slices, writes it whole, and reports progress up to 1', async () => {
    const { transport, progress, done } = run([slice(0, 1000), slice(1000, 2000), slice(2000, 2500)])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
    expect(transport.requests.map((r) => r.headers?.Range)).toEqual(['bytes=0-999', 'bytes=1000-1999', 'bytes=2000-2499'])
    expect(progress).toEqual([0.4, 0.8, 1])
    transport.assertDone()
  })

  it('uses 8 MiB slices at most by default', () => expect(CHUNK_BYTES).toBe(8 * 1024 * 1024))

  it('sizes each slice to the speed of the last one, from a small first slice', async () => {
    // A slow Tor bridge (a user's, 2026-11-16: ~30 KB/s): a fixed 8 MiB slice never finished in time.
    const KiB = 1024
    const big = randomBytes(FIRST_CHUNK_BYTES + 512 * KiB + 600 * KiB)
    const at = (from: number, to: number): ReplayStep => ({
      url: URL_,
      status: 206,
      headers: { 'content-range': `bytes ${from}-${to - 1}/${big.length}` },
      body: big.subarray(from, to)
    })
    const a = FIRST_CHUNK_BYTES
    const b = a + 512 * KiB
    // Each slice reads the clock when it starts and when it lands: 40 s for 1 MiB, then 2 s for 512 KiB.
    const clock = [0, 40_000, 40_000, 42_000, 42_000, 43_000]
    const { transport, done } = run([at(0, a), at(a, b), at(b, big.length)], {
      size: big.length,
      sha512: createHash('sha512').update(big).digest('base64'),
      chunkBytes: undefined,
      now: () => clock.shift()!
    })
    await done
    expect(transport.requests.map((r) => r.headers?.Range)).toEqual([
      `bytes=0-${a - 1}`,
      // 1 MiB in 40 s: half as much fits in 20 s.
      `bytes=${a}-${b - 1}`,
      // 512 KiB in 2 s: 5 MiB would fit in 20 s, the rest of the file is less.
      `bytes=${b}-${big.length - 1}`
    ])
    expect(Buffer.compare(await readFile(dest), big)).toBe(0)
  })

  it('accepts a server that ignores Range and sends everything with 200', async () => {
    const { done } = run([{ url: URL_, status: 200, body: bytes }])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
  })

  it('works without a size from the feed, learning it from Content-Range', async () => {
    const { done } = run([slice(0, 1000), slice(1000, 2000), slice(2000, 2500)], { size: undefined })
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
  })

  it('deletes the file and fails FORBIDDEN when the checksum is wrong', async () => {
    const { done } = run([slice(0, 1000), slice(1000, 2000), slice(2000, 2500)], { sha512: 'AAAA' })
    await expect(done).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(existsSync(dest)).toBe(false)
  })

  it('fails when the server sends a different part than asked', async () => {
    const { done } = run([slice(0, 1000), slice(500, 1500)])
    await expect(done).rejects.toMatchObject({ code: 'NETWORK' })
    expect(existsSync(dest)).toBe(false)
  })

  it('fails when the total size disagrees with the feed', async () => {
    const { done } = run([slice(0, 1000, 9999)])
    await expect(done).rejects.toMatchObject({ code: 'NETWORK' })
  })

  it('fails instead of looping when the server stops sending bytes', async () => {
    const { done } = run([{ url: URL_, status: 206, headers: { 'content-range': 'bytes 0-0/2500' }, body: new Uint8Array() }])
    await expect(done).rejects.toMatchObject({ code: 'NETWORK' })
  })

  it('fails on an error status and leaves no partial file', async () => {
    const { done } = run([slice(0, 1000), { url: URL_, status: 404 }])
    await expect(done).rejects.toMatchObject({ code: 'NETWORK' })
    expect(existsSync(dest)).toBe(false)
    expect(await readdir(dirname(dest))).toEqual([])
  })

  it('starts over cleanly when a 200 answer (Range ignored) arrives mid-file', async () => {
    const { done } = run([slice(0, 1000), { url: URL_, status: 200, body: bytes }])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
  })

  it('rejects a whole-file answer that is not the expected file', async () => {
    const { done } = run([{ url: URL_, status: 200, body: randomBytes(2500) }])
    await expect(done).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(existsSync(dest)).toBe(false)
  })
})

describe('downloadVerified resuming', () => {
  const cut = (): ReplayStep => ({ url: URL_, fail: new Error('net::ERR_CONTENT_LENGTH_MISMATCH') })
  const partial = () => partialPath(dirname(dest), dest, sha512)
  const ranges = (t: Replay) => t.requests.map((r) => r.headers?.Range)

  it('retries a broken slice from the bytes already on disk, not from 0', async () => {
    const { transport, done } = run([slice(0, 1000), cut(), slice(1000, 2000), slice(2000, 2500)])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
    expect(ranges(transport)).toEqual(['bytes=0-999', 'bytes=1000-1999', 'bytes=1000-1999', 'bytes=2000-2499'])
    expect(existsSync(partial())).toBe(false)
    transport.assertDone()
  })

  it('halves the slice after one breaks', async () => {
    const big = randomBytes(FIRST_CHUNK_BYTES)
    const half = FIRST_CHUNK_BYTES / 2
    const at = (from: number, to: number): ReplayStep => ({
      url: URL_,
      status: 206,
      headers: { 'content-range': `bytes ${from}-${to - 1}/${big.length}` },
      body: big.subarray(from, to)
    })
    const { transport, done } = run([cut(), at(0, half), at(half, big.length)], {
      size: big.length,
      sha512: createHash('sha512').update(big).digest('base64'),
      chunkBytes: undefined,
      now: () => 0
    })
    await done
    expect(ranges(transport)).toEqual([`bytes=0-${big.length - 1}`, `bytes=0-${half - 1}`, `bytes=${half}-${big.length - 1}`])
  })

  it(`gives up after ${DOWNLOAD_ATTEMPTS} tries in a row that add nothing, and keeps the bytes, which the next call resumes`, async () => {
    // The first try keeps a slice before it breaks, so it does not count.
    const first = run([slice(0, 1000), cut(), cut(), cut(), cut()])
    await expect(first.done).rejects.toMatchObject({ code: 'NETWORK' })
    expect(existsSync(dest)).toBe(false)
    expect((await readFile(partial())).length).toBe(1000)

    // The next run (another route of the builds source) asks only for the rest.
    const second = run([slice(1000, 2000), slice(2000, 2500)])
    await second.done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
    expect(ranges(second.transport)).toEqual(['bytes=1000-1999', 'bytes=2000-2499'])
  })

  it('falls back to a full download when the server ignores Range on resume', async () => {
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(partial(), bytes.subarray(0, 1000))
    const { transport, done } = run([{ url: URL_, status: 200, body: bytes }])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
    expect(ranges(transport)).toEqual(['bytes=1000-1999'])
  })

  it('restarts from 0 when the resumed file fails its checksum, and keeps nothing bad', async () => {
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(partial(), randomBytes(1000))
    const { transport, done } = run([slice(1000, 2000), slice(2000, 2500), slice(0, 1000), slice(1000, 2000), slice(2000, 2500)])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
    expect(ranges(transport)).toEqual(['bytes=1000-1999', 'bytes=2000-2499', 'bytes=0-999', 'bytes=1000-1999', 'bytes=2000-2499'])
  })

  it('never keeps a file that still fails its checksum after the clean restart', async () => {
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(partial(), randomBytes(1000))
    const bad = randomBytes(2500)
    const { done } = run([slice(1000, 2000), slice(2000, 2500), { url: URL_, status: 200, body: bad }])
    await expect(done).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(existsSync(dest)).toBe(false)
    expect(existsSync(partial())).toBe(false)
  })

  it('starts over when the bytes on disk reach past the file the server has (416)', async () => {
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(partial(), randomBytes(1000))
    const { done } = run([{ url: URL_, status: 416 }, slice(0, 1000), slice(1000, 2000), slice(2000, 2500)], { size: undefined })
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
  })

  it('only checks a partial file that is already complete', async () => {
    await mkdir(dirname(dest), { recursive: true })
    await writeFile(partial(), bytes)
    const { transport, done } = run([])
    await done
    expect(Buffer.compare(await readFile(dest), bytes)).toBe(0)
    expect(transport.requests).toEqual([])
  })

  it('names the partial file after the checksum, so another release never resumes it', () => {
    expect(partialPath('/u', 'app.zip', 'AAA')).not.toBe(partialPath('/u', 'app.zip', 'BBB'))
    expect(partialPath('/u', '/x/app.zip', 'AAA')).toMatch(/^\/u\/app\.zip\.[0-9a-f]{16}\.part$/)
  })

  it('drops the partial files of older releases only', async () => {
    await mkdir(dir, { recursive: true })
    const keep = partialPath(dir, 'a.deb', 'new')
    await writeFile(keep, 'x')
    await writeFile(partialPath(dir, 'a.deb', 'old'), 'x')
    await writeFile(join(dir, 'other.zip'), 'x')
    await dropOtherPartials(dir, keep)
    expect((await readdir(dir)).sort()).toEqual([keep.slice(dir.length + 1), 'other.zip'].sort())
  })
})
