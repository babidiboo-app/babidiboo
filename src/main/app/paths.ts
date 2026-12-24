import nodePath, { type PlatformPath } from 'node:path'

/** Where the app keeps its own files. Built once in src/main/index.ts from app.getPath(). */
export interface AppPaths {
  /** app.getPath('userData'): database, logs. */
  userData: string
  /** Hidden folder for files kept only to seed (SPEC L190-193). */
  seeding: string
  /** Helper programs shipped or downloaded by the app (rqbit-helper, yt-dlp, ffmpeg). */
  bin: string
}

/**
 * True when `child` is `parent` itself or somewhere below it (no `..` escapes). `pathApi` is the
 * running system's path module; tests pass path.win32 to prove the Windows rules on any OS.
 */
export function isInside(parent: string, child: string, pathApi: PlatformPath = nodePath): boolean {
  const rel = pathApi.relative(pathApi.resolve(parent), pathApi.resolve(child))
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${pathApi.sep}`) && !pathApi.isAbsolute(rel))
}

/**
 * True for a path that names one place on this system. Stricter than path.isAbsolute on Windows,
 * which also accepts "\dir" and "/mnt/videos" (rooted on the current drive): those are what a
 * config copied from Linux or macOS holds, and they must not count as a folder here.
 */
export function isAbsolutePath(path: string, pathApi: PlatformPath = nodePath): boolean {
  if (!pathApi.isAbsolute(path)) return false
  return pathApi.sep === '/' || /^(?:[a-zA-Z]:[\\/]|[\\/]{2}[^\\/]+[\\/]+[^\\/])/.test(path)
}
