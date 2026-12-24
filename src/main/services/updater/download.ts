// Downloads one release file through the PoliteClient (so honest User-Agent, one request at a time
// per host, backoff on 429/503). The client buffers each answer, so the file is fetched in Range
// slices and written to disk as they arrive; the whole file is never held in memory.
// A server that ignores Range and answers 200 with the full body is accepted too.
//
// Slices are sized to the speed seen: the first is small, each next one is what the last speed
// fetches in SLICE_TARGET_MS (up to CHUNK_BYTES), and a slice that broke halves the next. Over a
// slow Tor bridge (tens of KB/s) a fixed 8 MiB slice never finished within the request timeout, so
// no byte was ever kept and the download sat at 0 % for good.
//
// The bytes go to a partial file next to the updates (partialPath), named after the file and its
// checksum. A broken slice (connection reset, Tor circuit dropped) is retried from the bytes already
// on disk; only tries that add no byte count toward the limit. A partial file left by a failed run
// is picked up by the next one, on whatever route the builds source tries next. The checksum from
// the feed still guards the whole file: a resumed file that does not match is deleted and fetched
// again from the start, never kept.
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, open, readdir, rename, rm, stat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import type { PoliteClient } from '../../http/polite'

/** The largest slice. */
export const CHUNK_BYTES = 8 * 1024 * 1024
/** The first slice, before any speed is known. */
export const FIRST_CHUNK_BYTES = 1024 * 1024
/** The smallest slice a broken one shrinks to. */
export const MIN_CHUNK_BYTES = 256 * 1024
/** How long one slice should take at the speed of the last one; well under the Tor request timeout. */
export const SLICE_TARGET_MS = 20_000
/** Tries in a row that add no byte before one download call gives up; every try resumes from the bytes on disk. */
export const DOWNLOAD_ATTEMPTS = 3
/** Pause before the next try. */
const RETRY_DELAY_MS = 2_000
const PARTIAL_SUFFIX = '.part'

export interface DownloadOptions {
  http: PoliteClient
  url: string
  dest: string
  /** Expected size in bytes when the feed states it. */
  size?: number
  /** Expected SHA-512, base64 (the format electron-builder feeds use). */
  sha512: string
  /** Where the bytes go while they arrive (partialPath); kept when the download breaks. Default: next to `dest`. */
  partial?: string
  /** Called with 0..1 after every slice. */
  onProgress?: (fraction: number) => void
  /** The largest slice; CHUNK_BYTES by default. */
  chunkBytes?: number
  attempts?: number
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  log?: (message: string) => void
}

/** The size of the next slice, carried across the tries of one download call. */
interface Pace {
  bytes: number
  readonly min: number
  readonly max: number
}

/** "bytes 0-99/250" → { start: 0, end: 99, total: 250 }; null when unreadable. */
export function parseContentRange(value: string | undefined): { start: number; end: number; total: number } | null {
  const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(value?.trim() ?? '')
  return match ? { start: Number(match[1]), end: Number(match[2]), total: Number(match[3]) } : null
}

/** The partial file in `dir` for the file `name` with checksum `sha512`: another release never resumes it. */
export function partialPath(dir: string, name: string, sha512: string): string {
  const tag = createHash('sha256').update(sha512).digest('hex').slice(0, 16)
  return join(dir, `${basename(name)}.${tag}${PARTIAL_SUFFIX}`)
}

/** Deletes the partial files in `dir` except `keep` (left by an older release). */
export async function dropOtherPartials(dir: string, keep: string): Promise<void> {
  const names = await readdir(dir).catch(() => [] as string[])
  await Promise.all(names.filter((name) => name.endsWith(PARTIAL_SUFFIX) && join(dir, name) !== keep).map((name) => rm(join(dir, name), { force: true })))
}

/** A failure the next try may get past: the network, or a resumed file to start over. */
class Retry extends AppError {
  constructor(message: string, cause?: unknown) {
    super('NETWORK', message, { cause })
  }
}

/** Sets the next slice to what the speed of the last one fetches in SLICE_TARGET_MS. */
function paceBy(pace: Pace, bytes: number, ms: number): void {
  pace.bytes = Math.round(Math.min(pace.max, Math.max(pace.min, (bytes * SLICE_TARGET_MS) / Math.max(ms, 1))))
}

/**
 * One try: from the bytes already in `partial` to the end, then the checksum. `kept.bytes` grows
 * with every slice written, so the caller knows a try that broke still moved forward.
 */
async function fetchInto(options: DownloadOptions, partial: string, pace: Pace, kept: { bytes: number }): Promise<void> {
  const { http, url, sha512, onProgress } = options
  const now = options.now ?? Date.now
  const log = options.log ?? (() => {})
  let total = options.size ?? Number.POSITIVE_INFINITY
  let hash = createHash('sha512')
  let offset = await stat(partial).then((s) => s.size, () => 0)
  if (offset > total) {
    await rm(partial, { force: true })
    offset = 0
  }
  if (offset > 0) {
    for await (const bytes of createReadStream(partial)) hash.update(bytes as Buffer)
    log(`resuming at ${offset} bytes`)
  }
  const resumed = offset > 0
  const file = await open(partial, resumed ? 'r+' : 'w')
  try {
    while (offset < total) {
      const last = Math.min(offset + pace.bytes, total) - 1
      let res
      const startedAt = now()
      try {
        res = await http.request({ url, headers: { Range: `bytes=${offset}-${last}` } })
      } catch (error) {
        if (error instanceof AppError && error.code === 'NETWORK') throw new Retry(error.message, error)
        throw error
      }
      let body = res.body
      if (res.status === 200) {
        // The whole file in one answer (Range ignored): start over from this body.
        if (offset > 0) {
          log('the server ignored Range; starting over')
          await file.truncate(0)
          hash = createHash('sha512')
          offset = 0
        }
        total = body.length
      } else if (res.status === 206) {
        const part = parseContentRange(res.headers['content-range'])
        if (!part || part.start !== offset) throw new Retry('The download server sent the wrong part of the file')
        if (Number.isFinite(total) && part.total !== total) throw new AppError('NETWORK', 'The download size does not match the feed')
        total = part.total
        if (body.length > part.end - part.start + 1) body = body.subarray(0, part.end - part.start + 1)
      } else if (res.status === 416 && offset > 0) {
        // The bytes on disk reach past the file the server has: they are not this file's.
        await file.truncate(0)
        throw new Retry('The download server has a shorter file than the one started')
      } else if (res.status >= 500 || res.status === 408) {
        throw new Retry(`The download server answered ${res.status}`)
      } else {
        throw new AppError('NETWORK', `The download server answered ${res.status}`)
      }
      if (body.length === 0) throw new Retry('The download stopped early')
      await file.write(body, 0, body.length, offset)
      hash.update(body)
      offset += body.length
      kept.bytes += body.length
      paceBy(pace, body.length, now() - startedAt)
      onProgress?.(Math.min(1, offset / total))
    }
    if (offset !== total) throw new AppError('NETWORK', 'The download is longer than expected')
  } finally {
    await file.close()
  }
  if (hash.digest('base64') !== sha512) {
    await rm(partial, { force: true })
    // Bytes kept from an earlier try may be what is wrong: one clean start before giving up.
    if (resumed) throw new Retry('The resumed download does not match its checksum; starting over')
    throw new AppError('FORBIDDEN', 'The downloaded update does not match its checksum')
  }
}

/**
 * Writes the verified file to `dest` or throws. A download that breaks keeps its partial file for
 * the next try (here, or the next call); one that fails its checks leaves nothing.
 */
export async function downloadVerified(options: DownloadOptions): Promise<void> {
  const partial = options.partial ?? partialPath(dirname(options.dest), options.dest, options.sha512)
  const attempts = Math.max(1, options.attempts ?? DOWNLOAD_ATTEMPTS)
  const sleep = options.sleep ?? delay
  const log = options.log ?? (() => {})
  await mkdir(dirname(partial), { recursive: true })
  await mkdir(dirname(options.dest), { recursive: true })
  const max = Math.max(1, options.chunkBytes ?? CHUNK_BYTES)
  const pace: Pace = { bytes: Math.min(FIRST_CHUNK_BYTES, max), min: Math.min(MIN_CHUNK_BYTES, max), max }
  for (let fruitless = 0; ; ) {
    const kept = { bytes: 0 }
    try {
      await fetchInto(options, partial, pace, kept)
      break
    } catch (error) {
      // Only a broken connection or a resumed file to start over may pass on the next try.
      const again = error instanceof Retry
      if (!again) await rm(partial, { force: true })
      fruitless = kept.bytes > 0 ? 0 : fruitless + 1
      if (!again || fruitless >= attempts) throw error
      // The slice that broke may have been too big for this road.
      pace.bytes = Math.max(pace.min, Math.floor(pace.bytes / 2))
      log(`download broke (${error instanceof Error ? error.message : String(error)}); trying again with ${Math.round(pace.bytes / 1024)} KiB slices`)
      await sleep(RETRY_DELAY_MS)
    }
  }
  try {
    await rename(partial, options.dest)
  } catch (error) {
    // A partial file on another disk than `dest` (electron-updater's cache folder).
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    await copyFile(partial, options.dest)
    await rm(partial, { force: true })
  }
}
