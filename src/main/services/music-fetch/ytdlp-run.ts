// How one track is fetched with yt-dlp: the command line, reading its progress lines, and turning
// its complaints into the failure words the Downloads tab understands.
import type { FailureCode } from '@shared/types'

export const PROGRESS_PREFIX = 'babi-progress'

export interface YtDlpArgsInput {
  videoId: string
  /** Output path without extension; yt-dlp adds the extension of the audio it produces. */
  outputStem: string
  /** The shipped ffmpeg (file path). */
  ffmpegLocation: string
  /** "name:path" for yt-dlp's --js-runtimes (the JavaScript engine YouTube needs). */
  jsRuntime: string
  /** socks5h:// URL of the app's local proxy (http/dnsSocks.ts): every name yt-dlp needs goes through private DNS. */
  proxy: string
}

/**
 * Best audio, kept as AAC in an .m4a when YouTube has it (it plays everywhere and takes tags and
 * a cover cleanly); converted only when it does not. Never any account or cookies.
 */
export function ytDlpArgs(input: YtDlpArgsInput): string[] {
  return [
    '--ignore-config',
    '--no-playlist',
    '--no-warnings',
    '--no-cache-dir',
    '--proxy',
    input.proxy,
    // yt-dlp fetches everything itself; the shipped ffmpeg has no network support (and no proxy).
    '--downloader',
    'native',
    '--no-mtime',
    '--newline',
    '--progress',
    '--progress-template',
    `download:${PROGRESS_PREFIX} %(progress.downloaded_bytes|0)s %(progress.total_bytes|0)s %(progress.total_bytes_estimate|0)s`,
    '--socket-timeout',
    '30',
    '--retries',
    '3',
    '--fragment-retries',
    '3',
    '--js-runtimes',
    input.jsRuntime,
    '--ffmpeg-location',
    input.ffmpegLocation,
    '-f',
    'bestaudio[ext=m4a]/bestaudio/best',
    '-x',
    '--audio-format',
    'm4a',
    '--audio-quality',
    '0',
    '-o',
    `${input.outputStem}.%(ext)s`,
    `https://music.youtube.com/watch?v=${input.videoId}`
  ]
}

/** 0–1 of the file downloaded, from one stdout line; null when the line is not a progress line. */
export function parseProgress(line: string): number | null {
  if (!line.startsWith(PROGRESS_PREFIX)) return null
  const [downloaded = 0, total = 0, estimate = 0] = line
    .slice(PROGRESS_PREFIX.length)
    .trim()
    .split(/\s+/)
    .map((part) => Number(part))
  const size = total > 0 ? total : estimate
  if (!(size > 0) || !Number.isFinite(downloaded)) return null
  return Math.min(1, Math.max(0, downloaded / size))
}

export interface YtDlpFailure {
  code: FailureCode
  /** YouTube asked us to slow down: the queue should wait and try again by itself. */
  rateLimited: boolean
  message: string
}

const RULES: { pattern: RegExp; code: FailureCode; rateLimited?: boolean }[] = [
  { pattern: /no space left on device|disk quota exceeded|errno 28/i, code: 'diskFull' },
  { pattern: /http error 429|too many requests|rate.?limit|try again later/i, code: 'serviceRefused', rateLimited: true },
  { pattern: /sign in to confirm|confirm you.re not a bot|http error 403|forbidden/i, code: 'serviceRefused' },
  {
    pattern: /video unavailable|private video|not available|has been removed|no longer available|copyright|members-only|age-restricted/i,
    code: 'noSource'
  },
  {
    pattern: /unable to download|urlopen error|name resolution|network is unreachable|connection (reset|refused|aborted)|timed out|getaddrinfo|ssl/i,
    code: 'network'
  }
]

/** Classifies a failed run from what yt-dlp said on stderr (last lines are the useful ones). */
export function classifyFailure(stderr: string[]): YtDlpFailure {
  const text = stderr.join('\n')
  const message = stderr.filter((line) => /^ERROR/i.test(line)).at(-1) ?? stderr.at(-1) ?? 'yt-dlp failed'
  for (const rule of RULES) if (rule.pattern.test(text)) return { code: rule.code, rateLimited: rule.rateLimited === true, message }
  return { code: 'unknown', rateLimited: false, message }
}
