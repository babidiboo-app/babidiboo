// babi-img://<source>/<path> serves pictures (posters, cast photos, artist pictures, covers)
// from a disk cache, so the renderer never talks to image hosts directly and pictures work offline
// once seen. Each source ("tmdb", "music") is registered by the slice that owns it.
import { createHash } from 'node:crypto'
import { mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '@shared/errors'
import type { PoliteClient } from '../http/polite'

export const IMAGE_SCHEME = 'babi-img'

/** Answers a picture, or null when this source does not have it (→ 404). */
export type ImageSource = (path: string) => Promise<Response | null>

/**
 * A transparent 1×1 GIF: the answer for a picture dropped because its page was left. No real
 * picture is 1×1, so the screens (Poster) know it and ask again when they still show it.
 */
export const DROPPED_PICTURE = Uint8Array.from(
  atob('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7'),
  (c) => c.charCodeAt(0)
)

export function createImageHandler(sources: Record<string, ImageSource>): (request: Request) => Promise<Response> {
  return async (request) => {
    const url = new URL(request.url)
    const source = Object.hasOwn(sources, url.hostname) ? sources[url.hostname] : undefined
    let path: string
    try {
      path = decodeURIComponent(url.pathname.replace(/^\//, ''))
    } catch {
      return new Response(null, { status: 404 })
    }
    if (!source || !path || path.split('/').includes('..')) return new Response(null, { status: 404 })
    try {
      return (await source(path)) ?? new Response(null, { status: 404 })
    } catch (error) {
      // Dropped because the user left the page that wanted it. Nothing went wrong, so no error status
      // (the renderer would log one, and could not tell it from a missing picture). The browser hands
      // one request to every box showing the same address, so the next page may be waiting on this
      // very answer: it is the 1×1 marker the screens ask again for, never stored.
      if (error instanceof AppError && error.code === 'CANCELLED') {
        return new Response(DROPPED_PICTURE as unknown as ArrayBuffer, {
          headers: { 'content-type': 'image/gif', 'cache-control': 'no-store' }
        })
      }
      return new Response(null, { status: 502 })
    }
  }
}

export interface CachedImageOptions {
  http: PoliteClient
  /** Folder for this source's cached pictures (created on first use). */
  dir: string
  /** Outside URL for a protocol path, or null when the path is not one this source serves (→ 404). */
  resolve(path: string): string | null | Promise<string | null>
  /** A cached picture older than this is fetched again; when that fails the old one is still served. */
  ttlMs: number
  /** Asked at each picture: aborted once the page showing it is left, which drops the picture (CANCELLED). */
  signal?: () => AbortSignal
  /** Injected in tests. */
  now?: () => number
}

/** What the picture is, from its first bytes: hosts disagree about content-type, magic numbers do not. */
export function sniffImageType(bytes: Uint8Array): string {
  const at = (i: number) => bytes[i]
  if (at(0) === 0xff && at(1) === 0xd8 && at(2) === 0xff) return 'image/jpeg'
  if (at(0) === 0x89 && at(1) === 0x50 && at(2) === 0x4e && at(3) === 0x47) return 'image/png'
  if (at(0) === 0x47 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x38) return 'image/gif'
  if (at(0) === 0x52 && at(1) === 0x49 && at(2) === 0x46 && at(3) === 0x46 && at(8) === 0x57 && at(9) === 0x45 && at(10) === 0x42 && at(11) === 0x50)
    return 'image/webp'
  return 'application/octet-stream'
}

function pictureResponse(bytes: Uint8Array): Response {
  return new Response(bytes as unknown as ArrayBuffer, {
    headers: { 'content-type': sniffImageType(bytes), 'cache-control': 'public, max-age=86400' }
  })
}

/**
 * An ImageSource backed by a folder of files. The protocol path decides the file name (hashed, so
 * nothing the renderer sends can reach outside `dir`); the picture itself comes through the
 * PoliteClient, one request at a time per host like every other outside call. Two requests for the
 * same picture at once share one download.
 */
export function createCachedImageSource(options: CachedImageOptions): ImageSource {
  const { http, dir, resolve, ttlMs, signal, now = Date.now } = options
  const inFlight = new Map<string, Promise<Response | null>>()

  async function readCached(file: string, allowStale: boolean): Promise<Uint8Array | null> {
    try {
      const { mtimeMs } = await stat(file)
      if (!allowStale && now() - mtimeMs > ttlMs) return null
      return await readFile(file)
    } catch {
      return null
    }
  }

  async function load(path: string): Promise<Response | null> {
    // Before any wait: the page on screen now is the one that wants this picture.
    const left = signal?.()
    const file = join(dir, createHash('sha256').update(path).digest('hex'))
    const fresh = await readCached(file, false)
    if (fresh) return pictureResponse(fresh)
    const url = await resolve(path)
    if (!url) return null
    let res
    try {
      res = await http.request({ url, signal: left })
    } catch (error) {
      const stale = await readCached(file, true)
      if (stale) return pictureResponse(stale)
      throw error
    }
    if (res.status === 404) return null
    if (res.status < 200 || res.status >= 300 || res.body.length === 0) {
      const stale = await readCached(file, true)
      if (stale) return pictureResponse(stale)
      throw new Error(`HTTP ${res.status} for picture ${url}`)
    }
    await mkdir(dir, { recursive: true })
    // Write beside, then rename: a half-written file is never read as a picture.
    const temp = `${file}.${process.pid}.tmp`
    await writeFile(temp, res.body)
    await rename(temp, file)
    return pictureResponse(res.body)
  }

  return (path) => {
    const running = inFlight.get(path)
    if (running) return running.then((r) => r?.clone() ?? null)
    const started = load(path).finally(() => inFlight.delete(path))
    inFlight.set(path, started)
    return started.then((r) => r?.clone() ?? null)
  }
}
