// Self-update (SPEC › Platforms, packages and hosting › Updates, per-format table).
//   Windows installer, Linux AppImage: electron-updater downloads in the background and installs when the app
//     quits, or at once with install(). A ready update is said once in the message bar ("Restart to update").
//   Linux .deb/.rpm/Arch package and macOS cannot install without the person (password, or a restart they
//     choose), so they ask first: window 1 "A new version is available" → download() →
//     window 2 "Update ready" → install(). Each window also offers later() and ignore() (choices.ts).
//     deb/rpm/pacman: install() runs the package manager as root, which asks for the password, then restarts.
//     Through pkexec and the package's own helper and polkit action when they are in place (plan.ts ›
//     decideInstall): the password window then says "babidiboo wants to install its update". Closing that
//     window is no failure: the update stays ready. Without them, electron-updater installs.
//     macOS: our own updater (download.ts + mac.ts): download, unzip, swap the bundle after quit, reopen. A copy
//     outside a folder it can write gets 'manual': its window points to the download page.
//   Anything else: 'unsupported', never checks.
// A check the person started in Settings opens no window: Settings shows the result.
// What a given install does is decided once in plan.ts. Every check runs on one route of the builds
// source (services/builds): the onion address over Tor first, the web address after. The route's
// feed file (feed.ts) says whether anything is newer; the download then goes the same way.
import { mkdir, readdir, rm } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { AppError } from '@shared/errors'
import type { UpdatePrompt, UpdateStatus } from '@shared/types'
import type { EventBus } from '../../app/events'
import type { BuildsRoute, BuildsSource } from '../builds/source'
import { mayAsk, REMIND_AFTER_MS, type IgnoreStore, type Later } from './choices'
import { downloadVerified, partialPath } from './download'
import { feedFileName, parseFeed, pickInstallFile, pickMacFile } from './feed'
import type { NativeUpdater, UpdaterHost } from './host'
import { buildSwapCommand, findAppBundle } from './mac'
import { decideInstall, decidePlan, pkexecOutcome, type NativePlan } from './plan'
import { isNewer } from './version'

export const CHECK_EVERY_MS = 60 * 60 * 1000
/** A nudge (window back in front, computer awake again) checks only when the last check began this long ago. */
export const NUDGE_AFTER_MS = 10 * 60 * 1000

export interface UpdaterService {
  status(): UpdateStatus
  /** The update window waiting for an answer (a window that opened late asks for it), or null. */
  prompt(): UpdatePrompt | null
  /** Checks at startup and every hour; emits updates.status (and updates.prompt when a window may ask). */
  start(): void
  /**
   * The person is back (the window came to the front, the computer woke up): a background check now, unless
   * one began in the last 10 minutes. Does nothing before start().
   */
  nudge(): void
  /**
   * One check now. Resolves when the check (and any download it started) is over; never rejects: failures
   * become the 'failed' status. `manual`: the person asked (Settings), so no window and no message bar note.
   */
  checkNow(options?: { manual?: boolean }): Promise<void>
  /**
   * "Download update" for a version waiting in 'available'. `fromPrompt`: asked in window 1, so window 2
   * ("Update ready") opens when the download is done. Never rejects, like checkNow.
   */
  download(options?: { fromPrompt?: boolean }): Promise<void>
  /** Restart into the downloaded update (deb/rpm/pacman: the computer asks for its password first). */
  install(): Promise<void>
  /** "Remind me later": no window about `version` until the next launch or for 24 hours. */
  later(version: string): void
  /** "Ignore this update": never a window about `version` again (Settings still offers it). */
  ignore(version: string): void
}

export interface UpdaterDeps {
  events: EventBus
  builds: BuildsSource
  ignored: IgnoreStore
  now?: () => number
}

type Mode = 'background' | 'manual' | 'download'

export function createUpdater(deps: UpdaterDeps, host: UpdaterHost): UpdaterService {
  const { events, builds, ignored } = deps
  const now = deps.now ?? Date.now
  const plan = decidePlan(host)
  /** deb/rpm/pacman and macOS: ask before downloading and before installing. */
  const asks = plan.kind === 'mac' || (plan.kind === 'native' && plan.needsPassword)

  let current: UpdateStatus = plan.kind === 'none' ? { state: 'unsupported' } : { state: 'idle' }
  /** Set once an update is downloaded; holds the platform's way to install it. */
  let installer: (() => void | Promise<void>) | null = null
  let running: Promise<void> | null = null
  let native: NativeUpdater | null = null
  let timer: NodeJS.Timeout | null = null
  /** When the last check (not a download) began, for nudge(). */
  let lastCheckAt = Number.NEGATIVE_INFINITY
  /** The person is looking at Settings for the running check: no window, no note. */
  let quiet = false
  /** The running download was asked for in window 1: window 2 follows. */
  let promptAfterDownload = false
  let prompt: UpdatePrompt | null = null
  let later: Later | null = null
  let laterTimer: NodeJS.Timeout | null = null
  /** Versions already said in the message bar this run. */
  const told = new Set<string>()

  function publish(next: UpdateStatus): void {
    current = next
    events.emit('updates.status', next)
  }

  function show(next: UpdatePrompt): void {
    prompt = next
    events.emit('updates.prompt', next)
  }

  /** Opens a window about what was found, unless the person said later or ignore for that version. */
  function offer(kind: UpdatePrompt['kind'], version: string): void {
    if (quiet || !mayAsk(version, ignored.load(), later, now())) return
    show({ kind, version, needsPassword: kind === 'ready' && plan.kind === 'native' && plan.needsPassword })
  }

  /** What was found: Windows/AppImage say a ready update in the message bar; the others open a window. */
  function found(next: Extract<UpdateStatus, { state: 'available' | 'ready' | 'manual' }>): void {
    publish(next)
    if (next.state === 'ready' && !asks) {
      if (quiet || told.has(next.version)) return
      told.add(next.version)
      events.emit('notes.push', {
        id: `update-ready-${next.version}`,
        level: 'info',
        key: 'common:update.ready',
        params: { version: next.version },
        action: 'update'
      })
    } else if (next.state === 'ready') {
      // Asked for in window 1: window 2 opens whatever was said before.
      if (promptAfterDownload) show({ kind: 'ready', version: next.version, needsPassword: next.needsPassword })
    } else offer(next.state, next.version)
  }

  /** Progress events are noisy: tell the window only when the whole percent changes. */
  function downloadProgress(version: string): (fraction: number) => void {
    let lastPercent = -1
    return (fraction) => {
      const percent = Math.floor(Math.min(1, Math.max(0, fraction)) * 100)
      if (percent === lastPercent) return
      lastPercent = percent
      publish({ state: 'downloading', version, progress: percent / 100 })
    }
  }

  async function updateNative(route: BuildsRoute, nativePlan: NativePlan, mode: Mode): Promise<void> {
    const feed = parseFeed(await route.http.text({ url: `${route.base}/${feedFileName(host.platform, host.arch)}` }))
    if (!isNewer(feed.version, host.version)) return publish({ state: 'upToDate' })
    pickInstallFile(feed, nativePlan.file)
    native ??= host.native(nativePlan.installOnQuit)
    const updater = native
    const offered = await updater.check(route.base, route.socks)
    if (!offered) return publish({ state: 'upToDate' })
    if (asks && mode !== 'download') return found({ state: 'available', version: offered.version })
    publish({ state: 'downloading', version: offered.version, progress: 0 })
    const file = await updater.download(downloadProgress(offered.version), route.http)
    installer = nativePlan.needsPassword ? () => installPackage(nativePlan, updater, file) : () => updater.quitAndInstall()
    found({ state: 'ready', version: offered.version, needsPassword: nativePlan.needsPassword })
  }

  /** deb/rpm/pacman: `file` is the downloaded package. */
  async function installPackage(nativePlan: NativePlan, updater: NativeUpdater, file: string): Promise<void> {
    const route = decideInstall(nativePlan, await host.ownInstall(), file)
    if (route.kind === 'electron-updater') return updater.quitAndInstall()
    const code = await host.run(route.command, route.args)
    switch (pkexecOutcome(code)) {
      case 'installed':
        return host.relaunch()
      case 'cancelled':
        return
      case 'failed':
        throw new Error(`The update could not be installed (pkexec exit code ${code ?? 'none'})`)
    }
  }

  async function updateMac(route: BuildsRoute, mode: Mode): Promise<void> {
    const { http, base } = route
    const feed = parseFeed(await http.text({ url: `${base}/${feedFileName('darwin', host.arch)}` }))
    if (!isNewer(feed.version, host.version)) return publish({ state: 'upToDate' })
    const file = pickMacFile(feed, host.arch)
    const bundle = host.bundlePath()
    // Not a bundle it can replace (opened from the disk image, from Downloads under App Translocation, or a
    // folder this user cannot write): the person downloads the new version and installs it like the first time.
    if (!bundle || !(await host.canReplace(bundle))) return found({ state: 'manual', version: feed.version })
    if (mode !== 'download') return found({ state: 'available', version: feed.version })

    publish({ state: 'downloading', version: feed.version, progress: 0 })
    const zip = join(host.updatesDir, file.url)
    const partial = partialPath(host.updatesDir, file.url, file.sha512)
    // An earlier update goes, except the bytes of this one a broken download left behind.
    for (const name of await readdir(host.updatesDir).catch(() => [])) {
      if (name !== basename(partial)) await rm(join(host.updatesDir, name), { recursive: true, force: true })
    }
    await downloadVerified({
      http,
      url: `${base}/${file.url}`,
      dest: zip,
      partial,
      size: file.size,
      sha512: file.sha512,
      onProgress: downloadProgress(feed.version),
      log: (message) => console.info(`[updater] ${message}`)
    })
    const extracted = join(host.updatesDir, 'app')
    await mkdir(extracted, { recursive: true })
    await host.extractZip(zip, extracted)
    await rm(zip, { force: true })
    const next = findAppBundle(extracted, await readdir(extracted))
    if (!next) throw new AppError('INTERNAL', 'The downloaded update does not contain the app')

    installer = () => host.quitAndRun(buildSwapCommand(process.pid, bundle, next, host.updatesDir))
    found({ state: 'ready', version: feed.version, needsPassword: false })
  }

  async function check(mode: Mode): Promise<void> {
    publish({ state: 'checking' })
    try {
      await builds.run(mode === 'download' ? 'update download' : 'update check', async (route) => {
        if (plan.kind === 'native') await updateNative(route, plan, mode)
        else await updateMac(route, mode)
      })
    } catch (error) {
      installer = null
      publish({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }

  /** One run at a time: a check or download asked during another waits for it, then runs (or shares it). */
  function run(mode: Mode, fromPrompt = false): Promise<void> {
    // Nothing to do on an unmanaged install, or once an update waits to be installed.
    if (plan.kind === 'none' || installer) return Promise.resolve()
    // Asking during a background check takes it over: its result then shows in Settings only.
    if (mode === 'manual') quiet = true
    if (mode !== 'download') lastCheckAt = now()
    if (running && mode !== 'download') return running
    const job: Promise<void> = (running ?? Promise.resolve())
      .then(() => {
        if (installer) return
        if (mode === 'download') {
          quiet = !fromPrompt
          promptAfterDownload = fromPrompt
        }
        return check(mode)
      })
      .finally(() => {
        if (running !== job) return
        running = null
        quiet = false
        promptAfterDownload = false
      })
    running = job
    return job
  }

  return {
    status: () => current,
    prompt: () => prompt,
    start() {
      if (plan.kind === 'none' || timer) return
      void run('background')
      timer = setInterval(() => void run('background'), CHECK_EVERY_MS)
      timer.unref()
    },
    nudge() {
      if (!timer || now() - lastCheckAt < NUDGE_AFTER_MS) return
      void run('background')
    },
    checkNow: (options = {}) => run(options.manual ? 'manual' : 'background'),
    download: (options = {}) => {
      prompt = null
      return run('download', options.fromPrompt === true)
    },
    async install() {
      if (!installer) throw new AppError('NOT_FOUND', 'No update is ready to install')
      try {
        await installer()
      } catch (error) {
        // The update stays ready: the user may have cancelled the password prompt and can try again.
        if (current.state === 'ready') publish({ ...current, installFailed: true })
        throw new AppError('INTERNAL', error instanceof Error ? error.message : String(error), { cause: error })
      }
    },
    later(version) {
      prompt = null
      later = { version, until: now() + REMIND_AFTER_MS }
      if (laterTimer) clearTimeout(laterTimer)
      // After 24 hours, ask again about whatever still waits for that version.
      laterTimer = setTimeout(() => {
        laterTimer = null
        if ((current.state === 'available' || current.state === 'ready' || current.state === 'manual') && current.version === version)
          offer(current.state, version)
      }, REMIND_AFTER_MS)
      laterTimer.unref()
    },
    ignore(version) {
      prompt = null
      ignored.save(version)
    }
  }
}
