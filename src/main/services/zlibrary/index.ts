// Z-Library (slice: zlibrary): searches the site, keeps the optional login, and fetches one book per
// row. A visitor's download comes first: the download page, opened in a hidden window (see
// ./visitor.ts). Where that gives nothing, a login gets a plain link from the site's app interface.
import { mkdir, rename, rm } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError } from '@shared/errors'
import type { BookLanguage, ZlibraryStatus } from '@shared/types'
import type { PoliteClient } from '../../http/polite'
import { zlibraryCover } from '../books/images'
import type { Tor } from '../builds/tor'
import { defaultFileFetch, downloadDefaults, downloadFile, removeFile, type FileFetch } from '../debrid/download'
import { abortError, isAbort, toMethodFailure } from '../debrid/failure'
import { createLedger } from '../debrid/ledger'
import type { ServiceDeps } from '../deps'
import { DailyLimit, MethodFailure, type ChosenRelease, type DownloadJob, type FetchedFile, type MethodProgress } from '../downloads/types'
import { isListedCopy } from './bookFile'
import { createSite, isRecord, untilAborted, WEB_URL, type Session, type SiteAnswer } from './site'
import type { ZlibraryCopy, ZlibraryService } from './types'
import { downloadAsVisitor, LIMIT_RETRY_MS, type VisitorDriver } from './visitor'

/** Tor, and what tests replace; the app uses the defaults for the rest. */
export interface ZlibraryOptions {
  /** Reaches the site's onion address where the web one is blocked; null = web address only. */
  tor: Tor | null
  torHttp?: (socks: string) => PoliteClient
  /** Moves the bytes of an account's download link (default: global fetch). */
  fetch?: FileFetch
  driver?: VisitorDriver
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
}

type Copy = Extract<ChosenRelease, { source: 'zlibrary' }>

/** Under this name the session sits with the other site logins, encrypted. */
const SESSION_KEY = 'z-library'
const SEARCH_RESULTS = '50'
const STATUS_TIMEOUT_MS = 20_000
const PROGRESS_EVERY_MS = 500
/** Once the site said a visitor's downloads are used up, other rows are told the same this long without opening a window each. */
const VISITOR_LIMIT_KEPT_MS = 10 * 60_000

/** The site's own names of the languages the app asks for. */
const LANGUAGES: Record<BookLanguage, string> = { en: 'english', fr: 'french', de: 'german', nl: 'dutch', es: 'spanish', it: 'italian' }

const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '')

/** A count as the site writes it (a number, sometimes as text); null when absent. */
const count = (value: unknown): number | null => (/^\d+$/.test(text(value)) ? Number(text(value)) : null)

function readCopy(book: unknown): ZlibraryCopy[] {
  if (!isRecord(book)) return []
  const id = text(book.id)
  const hash = text(book.hash)
  const title = text(book.title)
  const extension = text(book.extension).toLowerCase().replace(/^\./, '')
  // The first two become part of an address, the extension part of a file name.
  if (!/^\d+$/.test(id) || !/^\w+$/.test(hash) || !title || !/^[a-z0-9]+$/.test(extension)) return []
  const language = text(book.language).toLowerCase()
  const dl = text(book.dl)
  const md5 = text(book.md5).toLowerCase()
  // "5" or "Vol. 5"; several numbers ("1-3") are no single volume.
  const volume = /^\D*(\d+(?:\.\d+)?)\D*$/.exec(text(book.volume))?.[1]
  return [
    {
      id,
      hash,
      dl: /^\/dl\/[\w-]+$/.test(dl) ? dl : null,
      title,
      author: text(book.author) || null,
      series: text(book.series) || null,
      volume: volume === undefined ? null : Number(volume),
      year: count(book.year) || null,
      publisher: text(book.publisher) || null,
      edition: text(book.edition) || null,
      identifiers: text(book.identifier).split(',').map((code) => code.replace(/[\s-]/g, '').toUpperCase()).filter(Boolean),
      pages: count(book.pages) || null,
      coverUrl: zlibraryCover(text(book.cover)),
      language: (Object.keys(LANGUAGES) as BookLanguage[]).find((code) => LANGUAGES[code] === language) ?? null,
      extension,
      sizeBytes: count(book.filesize) || null,
      md5: /^[0-9a-f]{32}$/.test(md5) ? md5 : null
    }
  ]
}

const succeeded = (answer: SiteAnswer): boolean => count(answer.body.success) === 1
const complaint = (answer: SiteAnswer): string => text(answer.body.error) || text(answer.body.message) || `HTTP ${answer.status}`

/** The site no longer knows this session ("Please login"). */
const sessionEnded = (answer: SiteAnswer): boolean => !succeeded(answer) && (answer.status === 401 || answer.status === 403 || /log ?in/i.test(complaint(answer)))

function loggedInAs(email: string, user: unknown): Extract<ZlibraryStatus, { loggedIn: true }> {
  const facts = isRecord(user) ? user : {}
  return {
    loggedIn: true,
    email,
    perDay: count(facts.downloads_limit) ?? count(facts.dailyDownloadLimit),
    today: count(facts.downloads_today) ?? count(facts.dailyDownloadsCount)
  }
}

/** Turns "bytes so far" into progress reports with a smoothed speed; the row stays busy, not "0 %", until the first byte. */
function meter(report: (p: MethodProgress) => void, now: () => number): (done: number, total: number) => void {
  let lastReport = -Infinity
  let lastBytes = 0
  let speed = 0
  return (done, total) => {
    const at = now()
    if (done <= 0 || (at - lastReport < PROGRESS_EVERY_MS && done !== total)) return
    if (at > lastReport && done >= lastBytes && lastReport !== -Infinity) {
      const instant = ((done - lastBytes) / (at - lastReport)) * 1000
      speed = speed === 0 ? instant : 0.7 * speed + 0.3 * instant
    }
    lastReport = at
    lastBytes = done
    report({
      progress: total > 0 ? Math.min(1, done / total) : 0,
      stage: 'downloading',
      speed: speed > 0 ? speed : undefined,
      eta: speed > 0 && total > done ? (total - done) / speed : undefined
    })
  }
}

export function createZlibraryService(deps: ServiceDeps, options: ZlibraryOptions): ZlibraryService {
  const { db, http, settings } = deps
  const sleep = options.sleep ?? ((ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal }))
  const now = options.now ?? Date.now
  const fileFetch = options.fetch ?? defaultFileFetch
  const site = createSite({ http, tor: options.tor, torHttp: options.torHttp, sleep, now })
  const ledger = createLedger(db, () => new Date(now()))
  let driver = options.driver
  let visitorLimitUntil = 0
  /** Ends when the last visitor download asked for is over: one window at a time. */
  let visitorTurn: Promise<unknown> = Promise.resolve()

  function savedSession(): Session | null {
    const saved = settings.siteSecret(SESSION_KEY)
    if (!saved) return null
    try {
      const { email, userId, userKey } = JSON.parse(saved) as Partial<Session>
      return email && userId && userKey ? { email, userId, userKey } : null
    } catch {
      return null
    }
  }

  /** Forgets a session the site refused, unless a newer login took its place meanwhile. */
  function forget(refused: Session): void {
    if (savedSession()?.userKey === refused.userKey) settings.setSiteSecret(SESSION_KEY, null)
  }

  /** The account's day so far; null when the site no longer knows the session (then forgotten). */
  async function profile(session: Session, signal: AbortSignal): Promise<Extract<ZlibraryStatus, { loggedIn: true }> | null> {
    const answer = await site.call({ path: '/eapi/user/profile', session, signal })
    if (sessionEnded(answer)) {
      forget(session)
      return null
    }
    return loggedInAs(session.email, answer.body.user)
  }

  /** Fetches with the account. False when the site no longer knows the session. */
  async function asAccount(session: Session, copy: Copy, job: DownloadJob, dest: string, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<boolean> {
    /** No file came: is the account's day used up, or is it this copy? */
    const refusal = async (limitSuspected: boolean, why: string): Promise<Error> => {
      const day = await profile(session, signal).catch(() => null)
      if (signal.aborted) return abortError(signal)
      const spent = day && day.perDay !== null && day.today !== null ? day.today >= day.perDay : limitSuspected
      return spent ? new DailyLimit(true, LIMIT_RETRY_MS) : new MethodFailure('noSource', why)
    }

    const answer = await site.call({ path: `/eapi/book/${copy.id}/${copy.hash}/file`, session, signal })
    if (sessionEnded(answer)) {
      forget(session)
      return false
    }
    const file = isRecord(answer.body.file) ? answer.body.file : {}
    const link = text(file.downloadLink)
    if (file.allowDownload === false) throw await refusal(true, 'Z-Library does not give this file')
    // An onion link cannot be opened by a plain download.
    if (!succeeded(answer) || !URL.canParse(link) || new URL(link).hostname.endsWith('.onion'))
      throw await refusal(false, `Z-Library gave no link to the file (${complaint(answer)})`)

    try {
      await downloadFile(
        link,
        dest,
        {
          ...downloadDefaults,
          // Books are small: one connection is enough and asks less of the site.
          connections: 1,
          fetch: async (url, init) => {
            const response = await fileFetch(url, init)
            if (!/^text\/html\b/i.test(response.headers.get('content-type') ?? '')) return response
            // A page instead of the book: handled like a refused link, before any of it is saved.
            await response.body?.cancel()
            return new Response(null, { status: 403 })
          },
          store: ledger.parts(job.downloadId),
          sleep,
          now,
          onProgress
        },
        signal
      )
    } catch (error) {
      if (error instanceof MethodFailure && error.code === 'serviceRefused') throw await refusal(false, error.message)
      throw error
    }
    if (await isListedCopy(dest, copy)) return true
    await rm(dest, { force: true })
    throw await refusal(false, 'The file is not the one Z-Library listed')
  }

  async function asVisitor(copy: Copy, job: DownloadJob, dest: string, onProgress: (done: number, total: number) => void, signal: AbortSignal): Promise<void> {
    if (!copy.dl) throw new MethodFailure('noSource', 'Z-Library gives this file only to accounts')
    const before = visitorTurn
    const mine = Promise.withResolvers<void>()
    visitorTurn = before.then(() => mine.promise)
    try {
      await untilAborted(before, signal)
      if (now() < visitorLimitUntil) throw new DailyLimit(false, LIMIT_RETRY_MS)
      // The onion address is no way around a blocked web one here: it counts every visitor of the
      // world as one, so its limit is always used up.
      if (site.webBlocked()) throw new MethodFailure('noSource', 'The Z-Library web address is out of reach')
      // Dynamic on purpose: 'electron' only exists inside the app, and tests bring their own driver.
      driver ??= (await import('./electron-driver')).createElectronDriver()
      const partial = join(job.workDir, 'visitor.part')
      try {
        await downloadAsVisitor({ driver, url: WEB_URL + copy.dl, saveTo: partial, onProgress, sleep, now, signal })
        if (!(await isListedCopy(partial, copy))) throw new MethodFailure('noSource', 'The file is not the one Z-Library listed')
        await rename(partial, dest)
      } catch (error) {
        if (error instanceof DailyLimit) visitorLimitUntil = now() + VISITOR_LIMIT_KEPT_MS
        // Chromium cannot carry on from it later.
        await rm(partial, { force: true })
        throw error
      }
    } finally {
      mine.resolve()
    }
  }

  async function run(job: DownloadJob, report: (p: MethodProgress) => void, signal: AbortSignal): Promise<FetchedFile[]> {
    const copy = job.release
    const item = job.items[0]
    if (copy.source !== 'zlibrary' || !item) throw new MethodFailure('noSource', 'This grab is not a Z-Library book')
    const dest = join(job.workDir, `book.${copy.extension}`)
    const files = [{ itemId: item.itemId, path: dest }]
    if (await isListedCopy(dest, copy)) return files
    await mkdir(job.workDir, { recursive: true })
    report({ progress: 0, stage: 'resolving' })
    const onProgress = meter(report, now)
    try {
      await asVisitor(copy, job, dest, onProgress, signal)
    } catch (error) {
      // The account's own downloads are kept for what a visitor cannot get.
      const session = savedSession()
      if (signal.aborted || !session || !(await asAccount(session, copy, job, dest, onProgress, signal))) throw error
    }
    return files
  }

  return {
    kind: 'zlibrary',

    async search(query, signal) {
      const form: [string, string][] = [
        ['message', query.text],
        ['limit', SEARCH_RESULTS]
      ]
      if (query.language) form.push(['languages[]', LANGUAGES[query.language]])
      for (const extension of query.extensions ?? []) form.push(['extensions[]', extension])
      // Always as a visitor: the page a visitor downloads from is part of the answer.
      const answer = await site.call({ path: '/eapi/book/search', form, signal })
      if (!succeeded(answer) || !Array.isArray(answer.body.books)) throw new AppError('NETWORK', `Z-Library refused the search (${complaint(answer)})`)
      return answer.body.books.flatMap(readCopy)
    },

    async status() {
      const session = savedSession()
      if (!session) return { loggedIn: false }
      try {
        return (await profile(session, AbortSignal.timeout(STATUS_TIMEOUT_MS))) ?? { loggedIn: false }
      } catch {
        // Out of reach right now: still logged in, only the numbers are missing.
        return { loggedIn: true, email: session.email, perDay: null, today: null }
      }
    },

    async login(input) {
      const email = input.email.trim()
      let answer: SiteAnswer
      try {
        answer = await site.call({
          path: '/eapi/user/login',
          form: [
            ['email', email],
            ['password', input.password]
          ]
        })
      } catch (error) {
        if (error instanceof AppError) return { ok: false, reason: 'unreachable' }
        throw error
      }
      const user = isRecord(answer.body.user) ? answer.body.user : {}
      const session: Session = { email, userId: text(user.id), userKey: text(user.remix_userkey) }
      if (!succeeded(answer) || !session.userId || !session.userKey) {
        console.warn(`[zlibrary] login refused: ${complaint(answer)}`)
        return { ok: false, reason: /incorrect/i.test(complaint(answer)) ? 'wrongLogin' : 'refused' }
      }
      settings.setSiteSecret(SESSION_KEY, JSON.stringify(session))
      return { ok: true, status: loggedInAs(email, user) }
    },

    async logout() {
      settings.setSiteSecret(SESSION_KEY, null)
    },

    async fetch(job, report, signal) {
      try {
        return await run(job, report, signal)
      } catch (error) {
        if (signal.aborted) throw abortError(signal)
        // The daily limit is the queue's to handle (ask for a login, or move on), like an abort: never a failure.
        if (isAbort(error) || error instanceof DailyLimit) throw error
        throw toMethodFailure(error)
      }
    },

    async discard(job) {
      const parts = ledger.parts(job.downloadId)
      await Promise.all(parts.paths().map(removeFile))
      parts.clearAll()
      // Everything this job fetched lives in its own folder.
      if (job.workDir && isAbsolute(job.workDir) && parse(job.workDir).root !== job.workDir) await rm(job.workDir, { recursive: true, force: true })
    }
  }
}
