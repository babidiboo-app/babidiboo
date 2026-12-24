// Where the helper program lives: resources/bin in development, <resources>/bin once packaged
// (AppPaths.bin). `pnpm build:helper` writes the file under this exact name.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { HelperError } from './protocol'

export function helperFileName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return `babidiboo-torrent-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`
}

/** lyrebird, the Tor bridge transport (`pnpm build:transport`), next to the helper. */
export function transportFileName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return `lyrebird-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`
}

/** Absolute path of the bridge transport; throws HelperError('unavailable') when it is not there. */
export function locateTransport(
  binDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  exists: (path: string) => boolean = existsSync
): string {
  const path = join(binDir, transportFileName(platform, arch))
  if (!exists(path))
    throw new HelperError('unavailable', `The Tor bridge program is missing (${path}). Build it with "pnpm build:transport", or reinstall the app.`)
  return path
}

/** Absolute path of the helper program; throws HelperError('unavailable') when it is not there. */
export function locateHelper(
  binDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  exists: (path: string) => boolean = existsSync
): string {
  const path = join(binDir, helperFileName(platform, arch))
  if (!exists(path))
    throw new HelperError(
      'unavailable',
      `The torrent helper is missing (${path}). Build it with "pnpm build:helper", or reinstall the app.`
    )
  return path
}
