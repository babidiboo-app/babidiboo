// A visitor's download: the site's download page first runs a browser check, so it is opened in a
// hidden window, which passes the check by itself and then receives the file.
import { abortError } from '../debrid/failure'
import { DailyLimit, MethodFailure } from '../downloads/types'

export interface VisitorPage {
  title: string
  text: string
  /** The site's browser check is still running. */
  checking: boolean
}

export interface VisitorDownload {
  state: 'running' | 'completed' | 'failed'
  received: number
  /** 0 when the server did not say. */
  total: number
}

export interface VisitorWindow {
  /** Rejects when the address could not be opened. A load that turns into a download is no failure. */
  load(url: string): Promise<void>
  /** What the page shows; null while nothing is loaded. */
  page(): Promise<VisitorPage | null>
  /** The file being received; null until the site hands one over. */
  download(): VisitorDownload | null
  /** Stops an unfinished download and closes the window. */
  close(): void
}

export interface VisitorDriver {
  /** A hidden window whose first download is saved at `saveTo`. */
  open(saveTo: string): VisitorWindow
}

/** The site does not say when its count starts again; a waiting row looks again after this long. */
export const LIMIT_RETRY_MS = 3 * 3600_000

const LOOK_EVERY_MS = 500
/** Longest wait for the file to start; the check itself takes about 5 seconds. */
const START_MS = 45_000
/** A page that is no longer checking and has given no file for this long never will. */
const SETTLED_MS = 10_000
const SILENT_MS = 60_000

/**
 * The page that says the visitor's downloads are used up. Its wording depends on the language it is
 * shown in: the word for "limit" (limit, limite, límite, Tageslimit, limiet) close to "24" (hours).
 */
const saysLimit = ({ title, text }: VisitorPage): boolean =>
  /daily limit reached/i.test(`${title}\n${text}`) || /l[ií]mi(t|et)[\s\S]{0,300}\b24\b/i.test(`${title}\n${text}`)

export interface VisitorRequest {
  driver: VisitorDriver
  url: string
  saveTo: string
  onProgress: (received: number, total: number) => void
  sleep: (ms: number, signal: AbortSignal) => Promise<void>
  now: () => number
  signal: AbortSignal
}

/** Resolves once the whole file is at `saveTo`. Rejects with DailyLimit, MethodFailure, or the abort. The window is closed either way. */
export async function downloadAsVisitor({ driver, url, saveTo, onProgress, sleep, now, signal }: VisitorRequest): Promise<void> {
  const win = driver.open(saveTo)
  try {
    let unreachable = false
    let asking = false
    let page: VisitorPage | null = null
    win.load(url).catch(() => {
      unreachable = true
    })
    const began = now()
    let settledAt: number | null = null
    let received = -1
    let movedAt = began
    for (;;) {
      if (signal.aborted) throw abortError(signal)
      const download = win.download()
      if (download) {
        if (download.received > received) {
          received = download.received
          movedAt = now()
          onProgress(received, download.total)
        }
        if (download.state === 'completed') return
        if (download.state === 'failed' || now() - movedAt > SILENT_MS) throw new MethodFailure('network', 'The download from Z-Library stopped')
      } else {
        if (unreachable) throw new MethodFailure('network', 'The Z-Library download page could not be opened')
        // Not waited for: a page busy with its check can take long to answer, and the time limits below must still count.
        if (!asking) {
          asking = true
          win
            .page()
            .then(
              (seen) => (page = seen),
              () => (page = null)
            )
            .finally(() => (asking = false))
        }
        const shown = page as VisitorPage | null
        if (shown && saysLimit(shown)) throw new DailyLimit(false, LIMIT_RETRY_MS)
        if (!shown || shown.checking) settledAt = null
        else settledAt ??= now()
        if (settledAt !== null && now() - settledAt > SETTLED_MS) throw new MethodFailure('noSource', 'The Z-Library page gave no file')
        if (now() - began > START_MS)
          throw shown
            ? new MethodFailure('noSource', 'The Z-Library browser check did not end')
            : new MethodFailure('network', 'The Z-Library download page did not load')
      }
      await sleep(LOOK_EVERY_MS, signal)
    }
  } finally {
    win.close()
  }
}
