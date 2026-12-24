// The one place that knows where ffmpeg is: the audio-only build shipped in resources/bin
// (<resources>/bin once packaged, AppPaths.bin). `pnpm build:ffmpeg` writes it under this name.
// Everything that runs ffmpeg (YouTube Music tagging, yt-dlp, FLAC → MP3, tagging torrent files)
// asks here; nothing falls back to a program on the user's PATH.
import { existsSync } from 'node:fs'
import { join } from 'node:path'

export class FfmpegUnavailable extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FfmpegUnavailable'
  }
}

export function ffmpegFileName(platform: NodeJS.Platform = process.platform, arch: string = process.arch): string {
  return `ffmpeg-${platform}-${arch}${platform === 'win32' ? '.exe' : ''}`
}

/** Absolute path of the shipped ffmpeg; throws FfmpegUnavailable when it is not there. */
export function locateFfmpeg(
  binDir: string,
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
  exists: (path: string) => boolean = existsSync
): string {
  const path = join(binDir, ffmpegFileName(platform, arch))
  if (!exists(path)) throw new FfmpegUnavailable(`ffmpeg is missing (${path}). Build it with "pnpm build:ffmpeg", or reinstall the app.`)
  return path
}
