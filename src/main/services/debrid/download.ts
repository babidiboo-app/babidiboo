// Our own downloader for unrestricted debrid links: several connections at once, each writing its
// byte range straight into the file, with the finished ranges saved so a pause, a crash or a
// restart carries on from the gaps (rdt-client starts over). The file is written as
// "<name>.part" and renamed when every byte is there.
//
// Bytes come over a plain fetch, not the PoliteClient: that one buffers whole bodies and runs one
// request per host, and these are multi-gigabyte files from the user's own premium download host.
import { mkdir, open, rename, rm, stat } from 'node:fs/promises'
import { dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { USER_AGENT } from '../../http/polite'
import { MethodFailure } from '../downloads/types'
import { abortError, isPrivateDnsFailure } from './failure'
import { addRange, chop, covered, gaps, type Range } from './ranges'

export type FileFetch = (url: string, init: { headers: Record<string, string>; signal: AbortSignal }) => Promise<Response>

export const defaultFileFetch: FileFetch = (url, init) => globalThis.fetch(url, { ...init, redirect: 'follow' })

/** What survives a restart for one file. */
export interface SavedParts {
  url: string
  totalBytes: number
  ranges: Range[]
}

export interface PartStore {
  load(path: string): SavedParts | null
  save(path: string, parts: SavedParts): void
  clear(path: string): void
}

export interface DownloadOptions {
  fetch: FileFetch
  store: PartStore
  connections: number
  /** Largest byte range one request asks for. */
  chunkBytes: number
  /** Failed attempts in a row (no byte gained) before the download gives up. */
  retries: number
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  /** A connection that sends nothing for this long (no answer, or no byte mid-file) is dropped and asked again. */
  hangMs: number
  now: () => number
  /** Called with the bytes that are on disk for this file, whenever it grows. */
  onProgress: (doneBytes: number, totalBytes: number) => void
}

export const downloadDefaults = {
  connections: 4,
  chunkBytes: 32 * 1024 * 1024,
  retries: 4,
  sleep: (ms: number, signal: AbortSignal) => delay(ms, undefined, { signal }),
  hangMs: 60_000,
  now: Date.now
} satisfies Partial<DownloadOptions>

const PERSIST_EVERY_MS = 2000

interface Probe {
  total: number
  /** The server honours Range requests. */
  ranged: boolean
}

/** Retry wait: Retry-After when sent, else 2, 4, 8… seconds. */
function backoff(response: Response | null, attempt: number): number {
  const hinted = Number(response?.headers.get('retry-after'))
  return Number.isFinite(hinted) && hinted > 0 ? Math.min(hinted * 1000, 60_000) : Math.min(2000 * 2 ** attempt, 60_000)
}

/** `answers`: a status of 400 or more that the caller reads itself instead of it being a refusal. */
async function request(url: string, range: string | null, o: DownloadOptions, signal: AbortSignal, answers?: number): Promise<Response> {
  const headers: Record<string, string> = { 'user-agent': USER_AGENT }
  if (range) headers.range = range
  for (let attempt = 0; ; attempt++) {
    let response: Response
    const hung = new AbortController()
    const timer = setTimeout(() => hung.abort(new Error('The download server did not answer')), o.hangMs)
    try {
      response = await o.fetch(url, { headers, signal: AbortSignal.any([signal, hung.signal]) })
    } catch (error) {
      if (signal.aborted) throw abortError(signal)
      if (attempt >= o.retries)
        throw new MethodFailure(isPrivateDnsFailure(error) ? 'privateDns' : 'network', 'Could not reach the download server')
      await o.sleep(backoff(null, attempt), signal)
      continue
    } finally {
      clearTimeout(timer)
    }
    if (response.status < 400 || response.status === answers) return response
    await response.body?.cancel()
    // Busy or broken server: wait and ask again. Anything else is a refusal (expired link, gone, forbidden).
    if (response.status !== 429 && response.status < 500)
      throw new MethodFailure('serviceRefused', `The download link was refused (HTTP ${response.status})`)
    if (attempt >= o.retries) throw new MethodFailure('network', `The download server is busy (HTTP ${response.status})`)
    await o.sleep(backoff(response, attempt), signal)
  }
}

async function probe(url: string, o: DownloadOptions, signal: AbortSignal): Promise<Probe> {
  let response = await request(url, 'bytes=0-0', o, signal, 416)
  await response.body?.cancel()
  if (response.status === 416) {
    // Some hosts refuse a part of a file but give the whole (Z-Library's does); an empty file has no first byte either.
    response = await request(url, null, o, signal)
    await response.body?.cancel()
  }
  if (response.status === 206) {
    const total = Number(/\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '')?.[1])
    if (Number.isSafeInteger(total)) return { total, ranged: true }
    throw new MethodFailure('network', 'The download server did not say how big the file is')
  }
  const length = Number(response.headers.get('content-length'))
  if (!Number.isSafeInteger(length)) throw new MethodFailure('network', 'The download server did not say how big the file is')
  return { total: length, ranged: false }
}

async function exists(path: string): Promise<number | null> {
  try {
    return (await stat(path)).size
  } catch {
    return null
  }
}

/**
 * Downloads `url` to `dest` and resolves once `dest` is complete. Rejects with MethodFailure, or
 * with an AbortError when the signal stops it (the partial data and saved ranges are kept).
 */
export async function downloadFile(url: string, dest: string, o: DownloadOptions, signal: AbortSignal): Promise<void> {
  const part = `${dest}.part`
  await mkdir(dirname(dest), { recursive: true })

  const { total, ranged } = await probe(url, o, signal)
  let done: Range[] = []
  const saved = ranged ? o.store.load(dest) : null
  if (saved && saved.totalBytes === total && (await exists(part)) === total) done = saved.ranges
  else o.store.clear(dest)

  const handle = await open(part, done.length ? 'r+' : 'w+')
  let lastSaved = o.now()
  const persist = (force: boolean): void => {
    if (!ranged || (!force && o.now() - lastSaved < PERSIST_EVERY_MS)) return
    lastSaved = o.now()
    o.store.save(dest, { url, totalBytes: total, ranges: done })
  }
  let written = covered(done, total)
  const record = (start: number, length: number): void => {
    done = addRange(done, start, start + length)
    written += length
    o.onProgress(written, total)
    persist(false)
  }

  const inner = new AbortController()
  const stop = (): void => inner.abort(signal.reason)
  signal.addEventListener('abort', stop, { once: true })
  try {
    o.onProgress(written, total)
    if (total > 0 && ranged) {
      await handle.truncate(total)
      const queue = chop(gaps(done, total), o.chunkBytes)
      const workers = Array.from({ length: Math.min(o.connections, queue.length) }, async () => {
        for (let next = queue.shift(); next; next = queue.shift()) await fetchRange(url, next, handle, o, inner.signal, record)
      })
      // First failure wins and stops the others.
      await Promise.all(workers.map((w) => w.catch((error: unknown) => {
        inner.abort(error)
        throw error
      })))
    } else if (total > 0) {
      await handle.truncate(0)
      await fetchWhole(url, handle, o, inner.signal, (length) => {
        written += length
        o.onProgress(written, total)
      })
    }
    if (signal.aborted) throw abortError(signal)
    if (ranged && covered(done, total) !== total) throw new MethodFailure('network', 'The download ended with parts missing')
    if (!ranged && written !== total) throw new MethodFailure('network', 'The download ended early')
    await handle.close()
    await rename(part, dest)
    o.store.clear(dest)
  } catch (error) {
    persist(true)
    await handle.close().catch(() => undefined)
    throw signal.aborted ? abortError(signal) : error
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/**
 * Writes the first `limit` bytes of `url` (the whole file when smaller) to `dest` and resolves true.
 * Resolves false, writing nothing, when the server ignores Range: the head cannot be had on its own.
 * Counts toward no progress.
 */
export async function downloadHead(url: string, dest: string, limit: number, o: DownloadOptions, signal: AbortSignal): Promise<boolean> {
  const { total, ranged } = await probe(url, o, signal)
  if (!ranged || total === 0) return false
  await mkdir(dirname(dest), { recursive: true })
  const handle = await open(dest, 'w')
  try {
    await fetchRange(url, [0, Math.min(limit, total)], handle, o, signal, () => {})
  } finally {
    await handle.close()
  }
  if (signal.aborted) throw abortError(signal)
  return true
}

/** The next piece of a body, or a rejection after `ms` with none: the connection hangs without closing. */
async function readOrHang(reader: ReadableStreamDefaultReader<Uint8Array>, ms: number): ReturnType<ReadableStreamDefaultReader<Uint8Array>['read']> {
  let timer: NodeJS.Timeout | undefined
  const hung = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => undefined)
      reject(new Error('The download server stopped sending'))
    }, ms)
  })
  try {
    return await Promise.race([reader.read(), hung])
  } finally {
    clearTimeout(timer)
  }
}

/** Fetches [start, end) in one or more requests, carrying on after a dropped connection. */
async function fetchRange(
  url: string,
  [start, end]: Range,
  handle: Awaited<ReturnType<typeof open>>,
  o: DownloadOptions,
  signal: AbortSignal,
  record: (start: number, length: number) => void
): Promise<void> {
  let at = start
  let failures = 0
  while (at < end) {
    const before = at
    try {
      const response = await request(url, `bytes=${at}-${end - 1}`, o, signal)
      if (response.status !== 206 || !response.body) {
        await response.body?.cancel()
        throw new MethodFailure('network', 'The download server stopped honouring ranges')
      }
      const reader = response.body.getReader()
      for (;;) {
        const { done, value } = await readOrHang(reader, o.hangMs)
        if (done) break
        // Never write past the range even if the server sends more.
        const chunk = value.length > end - at ? value.subarray(0, end - at) : value
        await handle.write(chunk, 0, chunk.length, at)
        record(at, chunk.length)
        at += chunk.length
        if (at >= end) {
          await reader.cancel()
          break
        }
      }
    } catch (error) {
      if (signal.aborted) throw abortError(signal)
      if (error instanceof MethodFailure) throw error
      if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw new MethodFailure('diskFull', 'The disk is full')
      if ((error as NodeJS.ErrnoException).code) throw error
      // A dropped connection: ask again from where this one stopped.
    }
    if (at >= end) return
    failures = at > before ? 0 : failures + 1
    if (failures > o.retries) throw new MethodFailure('network', 'The connection to the download server kept dropping')
    await o.sleep(backoff(null, failures), signal)
  }
}

/** For servers without Range support: one stream, no resume. */
async function fetchWhole(
  url: string,
  handle: Awaited<ReturnType<typeof open>>,
  o: DownloadOptions,
  signal: AbortSignal,
  grew: (length: number) => void
): Promise<void> {
  const response = await request(url, null, o, signal)
  if (!response.body) throw new MethodFailure('network', 'The download server sent no data')
  const reader = response.body.getReader()
  let at = 0
  try {
    for (;;) {
      const { done, value } = await readOrHang(reader, o.hangMs)
      if (done) break
      await handle.write(value, 0, value.length, at)
      at += value.length
      grew(value.length)
    }
  } catch (error) {
    if (signal.aborted) throw abortError(signal)
    if ((error as NodeJS.ErrnoException).code === 'ENOSPC') throw new MethodFailure('diskFull', 'The disk is full')
    if ((error as NodeJS.ErrnoException).code) throw error
    throw new MethodFailure('network', 'The connection to the download server dropped')
  }
}

/** Removes a file and its partial copy. */
export async function removeFile(path: string): Promise<void> {
  await Promise.all([rm(path, { force: true }), rm(`${path}.part`, { force: true })])
}
