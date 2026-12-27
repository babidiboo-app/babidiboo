// Self-update (SPEC › Platforms, packages and hosting › Updates, per-format table).
//   Windows installer, Linux AppImage: electron-updater downloads in the background and installs when the app
//     quits, or at once with install(). A ready update is said in the message bar ("Restart to update"), and
//     said again every REMIND_AFTER_MS while it waits.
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
// Checks go on while an update waits: a newer one takes its place, so nobody installs an old update.
// install() is refused while something downloads, and offered again once the downloads are over.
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

/**
 * The rest between the end of one check and the start of the next, also for nudge(). One check is a single
 * small file, but on a network that blocks Tor it can keep a Tor helper busy for minutes (builds/tor.ts), so
 * the rest is counted from the end.
 */
export const CHECK_EVERY_MS = 10 * 60 * 1000
/** Downloads count as over after this long without one: the next in the queue starts a moment after the last. */
export const DOWNLOADS_OVER_MS = 5_000

export interface UpdaterService {
  status(): UpdateStatus
  /** The update window waiting for an answer (a window that opened late asks for it), or null. */
  prompt(): UpdatePrompt | null
  /** Checks at startup, then CHECK_EVERY_MS after each check; emits updates.status (and updates.prompt when a window may ask). */
  start(): void
  /**
   * The person is back (the window came to the front, the computer woke up, which froze the timer): a
   * background check now, unless one ended less than CHECK_EVERY_MS ago. Does nothing before start().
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
  /**
   * Restart into the downloaded update (deb/rpm/pacman: the computer asks for its password first). Refused
   * with SERVICE_BUSY while something downloads: the status says so, and the update is offered again after.
   */
  install(): Promise<void>
  /** "Remind me later": no window about `version` until the next launch or for REMIND_AFTER_MS. */
  later(version: string): void
  /** "Ignore this update": never a window about `version` again (Settings still offers it). */
  ignore(version: string): void
}

export interface UpdaterDeps {
  events: EventBus
  builds: BuildsSource
  ignored: IgnoreStore
  /** True while a download is being fetched or finished: a restart would interrupt it. */
  downloadsRunning(): boolean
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
  /** The downloaded update, with the platform's way to install it. */
  let ready: { version: string; install(): void | Promise<void> } | null = null
  /** The package manager is at work (it may be asking for the password): its file must stay. */
  let installing = false
  let running: Promise<void> | null = null
  let native: NativeUpdater | null = null
  let started = false
  let timer: NodeJS.Timeout | null = null
  let lastEndedAt = Number.NEGATIVE_INFINITY
  /** The person is looking at Settings for the running check: no window, no note. */
  let quiet = false
  /** The running download was asked for in window 1: window 2 follows. */
  let promptAfterDownload = false
  let prompt: UpdatePrompt | null = null
  let later: Later | null = null
  let laterTimer: NodeJS.Timeout | null = null
  /** What the message bar last said, and when. */
  let told: { version: string; at: number } | null = null
  let downloadsOver: NodeJS.Timeout | null = null

  function publish(next: UpdateStatus): void {
    current = next
    events.emit('updates.status', next)
  }

  function show(next: UpdatePrompt): void {
    prompt = next
    events.emit('updates.prompt', next)
  }

  /** Opens a window about what was found, unless it is open already or the person said later or ignore for that version. */
  function offer(kind: UpdatePrompt['kind'], version: string): void {
    if (quiet || !mayAsk(version, ignored.load(), later, now())) return
    if (prompt?.kind === kind && prompt.version === version) return
    show({ kind, version, needsPassword: kind === 'ready' && plan.kind === 'native' && plan.needsPassword })
  }

  /** An update waits to be installed: the message bar (Windows/AppImage) or a window says so, not too often. */
  function remind(version: string): void {
    if (asks) return offer('ready', version)
    if (quiet || (told?.version === version && now() - told.at < REMIND_AFTER_MS)) return
    told = { version, at: now() }
    events.emit('notes.push', {
      id: `update-ready-${version}`,
      level: 'info',
      key: 'common:update.ready',
      params: { version },
      action: 'update'
    })
  }

  /** What was found: Windows/AppImage say a ready update in the message bar; the others open a window. */
  function found(next: Extract<UpdateStatus, { state: 'available' | 'ready' | 'manual' }>): void {
    if (next.state !== 'ready') ready = null
    publish(next)
    if (next.state === 'ready' && !asks) remind(next.version)
    else if (next.state === 'ready') {
      // Asked for in window 1: window 2 opens whatever was said before.
      if (promptAfterDownload) show({ kind: 'ready', version: next.version, needsPassword: next.needsPassword })
    } else offer(next.state, next.version)
  }

  /** True when the builds folder's `version` changes nothing, after saying what still holds. */
  function nothingNewer(version: string): boolean {
    // An update that waits stays, also when the only newer one is ignored.
    if (ready && (!isNewer(version, ready.version) || (asks && ignored.load() === version))) {
      remind(ready.version)
      return true
    }
    if (isNewer(version, host.version)) return false
    publish({ state: 'upToDate' })
    return true
  }

  /** From here the earlier update's files go. */
  function startDownload(version: string): void {
    ready = null
    publish({ state: 'downloading', version, progress: 0 })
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
    if (nothingNewer(feed.version)) return
    pickInstallFile(feed, nativePlan.file)
    native ??= host.native(nativePlan.installOnQuit)
    const updater = native
    const offered = await updater.check(route.base, route.socks)
    if (!offered) return publish({ state: 'upToDate' })
    if (asks && mode !== 'download') return found({ state: 'available', version: offered.version })
    startDownload(offered.version)
    const file = await updater.download(downloadProgress(offered.version), route.http)
    ready = { version: offered.version, install: () => (nativePlan.needsPassword ? installPackage(nativePlan, updater, file) : updater.quitAndInstall()) }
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
    if (nothingNewer(feed.version)) return
    const file = pickMacFile(feed, host.arch)
    const bundle = host.bundlePath()
    // Not a bundle it can replace (opened from the disk image, from Downloads under App Translocation, or a
    // folder this user cannot write): the person downloads the new version and installs it like the first time.
    if (!bundle || !(await host.canReplace(bundle))) return found({ state: 'manual', version: feed.version })
    if (mode !== 'download') return found({ state: 'available', version: feed.version })

    startDownload(feed.version)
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

    ready = { version: feed.version, install: () => host.quitAndRun(buildSwapCommand(process.pid, bundle, next, host.updatesDir)) }
    found({ state: 'ready', version: feed.version, needsPassword: false })
  }

  async function check(mode: Mode): Promise<void> {
    // Something found earlier stays on screen, with its button, until the check finds something else.
    const held = mode !== 'download' && (current.state === 'available' || current.state === 'ready' || current.state === 'manual') ? current : null
    if (!held) publish({ state: 'checking' })
    try {
      await builds.run(mode === 'download' ? 'update download' : 'update check', async (route) => {
        if (plan.kind === 'native') await updateNative(route, plan, mode)
        else await updateMac(route, mode)
      })
    } catch (error) {
      if (held && current === held) return
      publish({ state: 'failed', message: error instanceof Error ? error.message : String(error) })
    }
  }

  function schedule(): void {
    if (!started) return
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void run('background'), CHECK_EVERY_MS)
    timer.unref()
  }

  /** One run at a time: a check or download asked during another waits for it, then runs (or shares it). */
  function run(mode: Mode, fromPrompt = false): Promise<void> {
    if (plan.kind === 'none') return Promise.resolve()
    if (installing) {
      schedule()
      return Promise.resolve()
    }
    // Asking during a background check takes it over: its result then shows in Settings only.
    if (mode === 'manual') quiet = true
    if (running && mode !== 'download') return running
    const job: Promise<void> = (running ?? Promise.resolve())
      .then(() => {
        if (mode === 'download') {
          if (ready) return
          quiet = !fromPrompt
          promptAfterDownload = fromPrompt
        }
        return check(mode)
      })
      .finally(() => {
        if (running !== job) return
        running = null
        lastEndedAt = now()
        schedule()
        quiet = false
        promptAfterDownload = false
      })
    running = job
    return job
  }

  // An install refused because something was downloading is offered again once the downloads are over.
  events.subscribe((event) => {
    if (event !== 'downloads.updated' && event !== 'downloads.removed') return
    if (downloadsOver || current.state !== 'ready' || !current.waitsForDownloads || deps.downloadsRunning()) return
    downloadsOver = setTimeout(() => {
      downloadsOver = null
      if (current.state !== 'ready' || !current.waitsForDownloads || deps.downloadsRunning()) return
      const { version, needsPassword } = current
      publish({ state: 'ready', version, needsPassword })
      told = null
      if (later?.version === version) later = null
      remind(version)
    }, DOWNLOADS_OVER_MS)
    downloadsOver.unref()
  })

  return {
    status: () => current,
    prompt: () => prompt,
    start() {
      if (plan.kind === 'none' || started) return
      started = true
      void run('background')
    },
    nudge() {
      if (!started || running || now() - lastEndedAt < CHECK_EVERY_MS) return
      void run('background')
    },
    checkNow: (options = {}) => run(options.manual ? 'manual' : 'background'),
    download: (options = {}) => {
      prompt = null
      return run('download', options.fromPrompt === true)
    },
    async install() {
      if (!ready) throw new AppError('NOT_FOUND', 'No update is ready to install')
      if (deps.downloadsRunning()) {
        if (current.state === 'ready') publish({ state: 'ready', version: current.version, needsPassword: current.needsPassword, waitsForDownloads: true })
        throw new AppError('SERVICE_BUSY', 'Downloads are running: the update waits until they are over')
      }
      installing = true
      try {
        await ready.install()
      } catch (error) {
        // The update stays ready: the user may have cancelled the password prompt and can try again.
        if (current.state === 'ready') publish({ ...current, installFailed: true })
        throw new AppError('INTERNAL', error instanceof Error ? error.message : String(error), { cause: error })
      } finally {
        installing = false
      }
    },
    later(version) {
      prompt = null
      later = { version, until: now() + REMIND_AFTER_MS }
      if (laterTimer) clearTimeout(laterTimer)
      // When the time is up, ask again about whatever still waits for that version.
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
