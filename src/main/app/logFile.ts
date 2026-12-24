// The main process's log in a file, so a packaged app (whose stdout goes nowhere) has one a friend
// can send: Settings › Version and updates › "Open log folder". One file grows to MAX_LOG_BYTES, then
// becomes the previous file and a new one starts: two files at most, about 2 MB.
//
// Every line is redacted first (createRedactor): the home folder becomes `~`, keys and tokens in
// URLs and Authorization headers become [hidden], and so does every secret the app has read from
// its secret store (debrid, TMDB and Fanart.tv keys, site logins). The console keeps writing to
// stdout as before; the file gets the same lines, redacted and time-stamped.
import { appendFileSync, mkdirSync, renameSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { format } from 'node:util'

export const LOG_FILE = 'main.log'
export const PREVIOUS_LOG_FILE = 'main.previous.log'
export const MAX_LOG_BYTES = 1024 * 1024
/** Shorter secrets are not hidden: replacing a few letters everywhere would garble the log. */
const MIN_SECRET_LENGTH = 6
const HIDDEN = '[hidden]'

export interface Redactor {
  redact(text: string): string
  /** Hides `secret` from now on; a JSON object's string values are hidden one by one (site logins). */
  hide(secret: string): void
}

/** Query parameters and fields whose value is a credential. */
const NAMES = 'api[_-]?key|apikey|access[_-]?token|token|passkey|password|secret'
const QUERY = new RegExp(`([?&](?:${NAMES})=)[^&#\\s"']+`, 'gi')
const FIELD = new RegExp(`(["']?(?:${NAMES})["']?\\s*[:=]\\s*["']?)[^"'\\s,&}]+`, 'gi')
const BEARER = /\b(Bearer\s+)[\w.~+/=-]+/gi

export function createRedactor(home: string): Redactor {
  const secrets = new Set<string>()
  // The home folder as written in a path, in a JSON string (doubled backslashes), and with forward slashes.
  const homes = home.length > 1 ? [...new Set([home, home.replaceAll('\\', '\\\\'), home.replaceAll('\\', '/')])] : []
  const homePattern = homes.length ? new RegExp(homes.map((h) => h.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'gi') : null
  return {
    redact(text) {
      let out = text
      for (const secret of secrets) out = out.replaceAll(secret, HIDDEN)
      out = out.replace(BEARER, `$1${HIDDEN}`).replace(QUERY, `$1${HIDDEN}`).replace(FIELD, `$1${HIDDEN}`)
      return homePattern ? out.replace(homePattern, '~') : out
    },
    hide(secret) {
      const values: string[] = [secret]
      try {
        const parsed: unknown = JSON.parse(secret)
        if (parsed && typeof parsed === 'object') values.push(...Object.values(parsed).filter((v): v is string => typeof v === 'string'))
      } catch {
        // Not JSON: a plain key.
      }
      for (const value of values) if (value.length >= MIN_SECRET_LENGTH) secrets.add(value)
    }
  }
}

export interface LogFile {
  /** Appends `text` (one or more whole lines); never throws. */
  write(text: string): void
}

/** The log in `dir`, rotated at `maxBytes`. A disk that refuses writes loses log lines, nothing else. */
export function createLogFile(dir: string, maxBytes = MAX_LOG_BYTES): LogFile {
  const file = join(dir, LOG_FILE)
  let size = 0
  try {
    mkdirSync(dir, { recursive: true })
    size = statSync(file).size
  } catch {
    // No file yet (or no folder): the first write makes it.
  }
  return {
    write(text) {
      try {
        const bytes = Buffer.byteLength(text)
        if (size > 0 && size + bytes > maxBytes) {
          renameSync(file, join(dir, PREVIOUS_LOG_FILE))
          size = 0
        }
        appendFileSync(file, text)
        size += bytes
      } catch {
        // Logging must never take the app down.
      }
    }
  }
}

const LEVELS = ['debug', 'log', 'info', 'warn', 'error'] as const

/** From now on every console call also goes, redacted, to `file`. */
export function teeConsole(file: LogFile, redactor: Redactor, now: () => Date = () => new Date()): void {
  for (const level of LEVELS) {
    const original = console[level].bind(console)
    console[level] = (...args: unknown[]) => {
      original(...args)
      file.write(`${now().toISOString()} ${level.toUpperCase()} ${redactor.redact(format(...args))}\n`)
    }
  }
}

/**
 * One log line's worth of an error: its name, code (AppError, failure or errno code) and message,
 * then each `cause` in turn (`← cause`), so a log line shows why and not only what failed.
 */
export function describeError(error: unknown, depth = 3): string {
  if (!(error instanceof Error)) return String(error)
  const code = 'code' in error ? error.code : undefined
  const head = `${error.name}${typeof code === 'string' || typeof code === 'number' ? ` [${code}]` : ''}: ${error.message}`
  return error.cause !== undefined && depth > 1 ? `${head} ← ${describeError(error.cause, depth - 1)}` : head
}
