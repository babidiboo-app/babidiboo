// Sends what a screen shows as an error (or a crash of the page) to main's log, with the screen it
// happened on, so "Something went wrong" in the window always has a line in main.log next to it.
import { isAppError } from '@shared/errors'

/** The screen on view (set by the nav), named in every report. */
let place = 'start'
/** Reports sent lately: a screen that re-renders an error reports it once. */
const recent = new Map<string, number>()
const QUIET_MS = 10_000

export function setErrorPlace(where: string): void {
  place = where
}

function describe(error: unknown): string {
  if (isAppError(error)) return `${error.code} ${error.message}`
  if (error instanceof Error) return `${error.name}: ${error.message}`
  return String(error)
}

/** Never throws, never waits: logging must not break the screen that failed. */
export function reportError(error: unknown, context?: string): void {
  const where = context ? `${place} (${context})` : place
  const message = describe(error).slice(0, 2000)
  const key = `${where}\n${message}`
  const now = Date.now()
  if ((recent.get(key) ?? -Infinity) > now - QUIET_MS) return
  recent.set(key, now)
  try {
    void window.babi.call('app.reportError', { where: where.slice(0, 300), message }).catch(() => undefined)
  } catch {
    // No bridge (a test without a fake main): nothing to report to.
  }
}
