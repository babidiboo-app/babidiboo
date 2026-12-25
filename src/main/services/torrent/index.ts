// Torrent engine (slice: torrent). Drives the librqbit helper (helpers/torrent) over its
// line-delimited JSON protocol: fetches the files a grab asked for, keeps seeding them
// off-screen under the rules of SPEC L184-195 (ratio 1.0 / 14 days / file gone; hidden music
// folder 7 days and a size cap) and survives the helper crashing or the app restarting.
import { mkdir, rm, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { musicLosslessAllowed, type FailureCode } from '@shared/types'
import type { ServiceDeps } from '../deps'
import {
  CopyQuestion,
  MethodFailure,
  stallWatch,
  type DownloadJob,
  type DownloadMethod,
  type FetchedFile,
  type MethodProgress,
  type PlacedFile
} from '../downloads/types'
import { magnetFromHash } from '../downloads/magnet'
import { PEEK_BYTES } from '../downloads/timestamps'
import { HelperClient, abortError, isAbortError } from './helper'
import { locateHelper } from './locate'
import { spawnHelper, type LaunchHelper } from './process'
import {
  HelperError,
  type Added,
  type HelperEvent,
  type ReadHeadArgs,
  type Resolved,
  type TorrentSource,
  type TorrentStatus
} from './protocol'
import { isLossless, matchFiles, missingFailure } from './select'
import { hiddenCapBytes, seedLimits, DAY_MS, HIDDEN_SEED_DAYS, SEED_DAYS, type SeedingSettings } from './seeding'
import { createTorrentStore, type StopReason, type TorrentFileRow, type TorrentRow } from './store'

export interface TorrentEngine extends DownloadMethod {
  kind: 'torrent'
  afterPlaced(job: DownloadJob, placed: PlacedFile[]): Promise<void>
  /** Starts the helper when torrents are still seeding (it is otherwise started by the first download). Never throws. */
  start(): Promise<void>
  /** Stops seeding per the rules; run hourly and after each finished download. */
  enforceSeeding(): Promise<void>
  stop(): Promise<void>
  /**
   * The queue renamed or moved fetched files of this download: keep serving them from their new
   * paths. `hidden` says whether the new place is the hidden seeding folder.
   */
  relocate(downloadId: number, moves: { from: string; to: string }[], options?: { hidden?: boolean }): Promise<void>
  /** Stops seeding this download's torrents (and deletes their files when asked). */
  stopSeeding(downloadId: number, options?: { deleteFiles?: boolean }): Promise<void>
  /** This download is still sharing the file at `path` with other people (it seeds from that very file). */
  sharesFile(downloadId: number, path: string): boolean
  /** Is there room in the hidden folder for `sizeBytes` more? Private sites are exempt from the cap. */
  hiddenRoom(sizeBytes: number, options: { private: boolean }): boolean
}

export interface TorrentEngineOptions {
  /** Starts the helper program. Default: the binary found in AppPaths.bin. */
  launch?: LaunchHelper
  now?: () => number
  sleep?: (ms: number) => Promise<void>
  /** Wait before the first restart of a crashed helper; doubles up to 30 s. Default 1000. */
  restartDelayMs?: number
  /** How long a magnet may wait for peers to send the torrent's details. Default 120. */
  metadataTimeoutSecs?: number
  /** How long stop() waits for the helper to leave before killing it. Default 5000. */
  stopGraceMs?: number
}

/** Saved in downloads.method_state: everything fetch() needs to carry on after a pause or restart. */
interface Plan {
  infohash: string
  /** Where the helper writes the torrent. */
  folder: string
  /** The folder is the hidden seeding folder (music kept for seeding). */
  hidden: boolean
  /** What happens once the files are here. */
  seed: 'seed' | 'off' | 'hiddenCap'
  /** Torrent file indexes being fetched. */
  files: number[]
  /** itemId → torrent file index; for an audiobook, all of its files in order. */
  selection: Record<string, number | number[]>
}

const MAX_RESTARTS = 6
const MAX_BACKOFF_MS = 30_000
const PERSIST_EVERY_MS = 30_000
const HOURLY_MS = 3_600_000
const CHECK_POLL_MS = 250

const defaultSleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms))
const log = (message: string, error?: unknown) => console.error(`[torrent] ${message}`, error ?? '')

const FAILURE_OF: Partial<Record<HelperError['code'], FailureCode>> = {
  disk_full: 'diskFull',
  metadata_timeout: 'noSource',
  bad_source: 'noSource',
  network: 'network'
}

/** The error a failed fetch should end with: aborts, MethodFailures and copy questions pass, the rest is mapped. */
function asFailure(error: unknown): Error {
  if (isAbortError(error) || error instanceof MethodFailure || error instanceof CopyQuestion) return error as Error
  if (error instanceof HelperError) {
    if (error.code === 'cancelled') return abortError()
    return new MethodFailure(FAILURE_OF[error.code] ?? 'unknown', error.message)
  }
  return new MethodFailure('unknown', error instanceof Error ? error.message : String(error))
}

const parsePlan = (state: unknown): Plan | null => {
  if (typeof state !== 'object' || state === null) return null
  const p = state as Partial<Plan>
  if (
    typeof p.infohash !== 'string' ||
    typeof p.folder !== 'string' ||
    typeof p.hidden !== 'boolean' ||
    !Array.isArray(p.files) ||
    typeof p.selection !== 'object' ||
    p.selection === null ||
    (p.seed !== 'seed' && p.seed !== 'off' && p.seed !== 'hiddenCap')
  )
    return null
  return p as Plan
}

const samePath = (a: string, b: string): boolean => {
  const [x, y] = [resolve(a), resolve(b)]
  return process.platform === 'win32' ? x.toLowerCase() === y.toLowerCase() : x === y
}

export function createTorrentEngine(deps: ServiceDeps, options: TorrentEngineOptions = {}): TorrentEngine {
  const { db, http, paths, settings, dns } = deps
  const now = options.now ?? Date.now
  const sleep = options.sleep ?? defaultSleep
  const store = createTorrentStore(db)
  const stateDir = join(paths.userData, 'torrent')
  const launch: LaunchHelper = options.launch ?? ((args) => spawnHelper(locateHelper(paths.bin), args))

  let stopped = false
  let booting: Promise<void> | null = null
  let recovering = false
  let hourly: NodeJS.Timeout | null = null
  let unsubscribe: (() => void) | null = null
  let enforcing: Promise<void> | null = null

  const statusListeners = new Set<(torrents: TorrentStatus[]) => void>()
  const crashListeners = new Set<() => void>()
  /** Bytes uploaded in earlier helper runs; the helper's own counter starts at 0 each run. */
  const uploadBase = new Map<string, number>()
  const lastPersist = new Map<string, number>()

  // ── helper process ────────────────────────────────────────────────────────
  const client = new HelperClient({
    launch,
    args: ['--state-dir', stateDir],
    onEvent: (event) => handleEvent(event),
    onCrash: (reason) => {
      log(`helper stopped (${reason})`)
      for (const listener of [...crashListeners]) listener()
      if (!stopped) void recover()
    }
  })

  const call = <T>(cmd: string, args: object = {}, signal?: AbortSignal): Promise<T> => client.call<T>(cmd, args, signal)
  /** Calls that must not fail the caller when the helper no longer knows the torrent or is gone. */
  const callQuietly = (cmd: string, args: object): Promise<void> =>
    call(cmd, args).then(
      () => undefined,
      (error: unknown) => {
        if (error instanceof HelperError && ['not_found', 'exited'].includes(error.code)) return
        log(`${cmd} failed`, error)
      }
    )

  const boot = async (): Promise<void> => {
    await mkdir(stateDir, { recursive: true })
    await client.start()
    void restore().catch((error: unknown) => log('restoring seeding torrents failed', error))
  }

  /** The helper is running when this resolves; throws HelperError when it cannot be started. */
  const ensure = (): Promise<void> => {
    if (client.running) return Promise.resolve()
    booting ??= boot().finally(() => {
      booting = null
    })
    return booting
  }

  async function recover(): Promise<void> {
    if (recovering) return
    recovering = true
    try {
      let delay = options.restartDelayMs ?? 1000
      while (!stopped) {
        await sleep(delay)
        if (stopped) return
        try {
          await ensure()
          return
        } catch (error) {
          log('restarting the helper failed', error)
          if (error instanceof HelperError && error.code === 'unavailable') return
          delay = Math.min(delay * 2, MAX_BACKOFF_MS)
        }
      }
    } finally {
      recovering = false
    }
  }

  // ── events ────────────────────────────────────────────────────────────────
  function handleEvent(event: HelperEvent): void {
    if (event.event === 'status') {
      for (const listener of [...statusListeners]) listener(event.torrents)
      for (const t of event.torrents) persistUploaded(t)
    } else if (event.event === 'limitReached') {
      void endSeeding(event.infohash, event.reason, false).catch((error: unknown) => log('ending seeding failed', error))
    } else if (event.event === 'resolve') {
      // The helper never asks the computer's DNS: every tracker and DHT name comes through here.
      const { query, host } = event
      dns.lookup(host).then(
        (found) => client.answer('resolved', { query, addresses: found.map((a) => a.address), error: null } satisfies Resolved),
        (error: NodeJS.ErrnoException) =>
          client.answer('resolved', { query, addresses: [], error: error.code === 'ENOTFOUND' ? 'notFound' : 'unreachable' } satisfies Resolved)
      )
    }
  }

  function persistUploaded(t: TorrentStatus, force = false): void {
    const base = uploadBase.get(t.infohash)
    if (base === undefined) return
    const last = lastPersist.get(t.infohash) ?? 0
    if (!force && now() - last < PERSIST_EVERY_MS) return
    lastPersist.set(t.infohash, now())
    store.setUploaded(t.infohash, base + t.uploadedBytes)
  }

  // ── hidden folder ─────────────────────────────────────────────────────────
  const hiddenRoom = (sizeBytes: number, opts: { private: boolean }): boolean => {
    if (opts.private) return true
    const s = settings.get()
    return store.hiddenBytes() + sizeBytes <= hiddenCapBytes(s.seeding, musicLosslessAllowed(s.quality.music))
  }

  /** Deletes the hidden folder of torrents whose seeding is over, once their download is finished with them. */
  async function sweepHidden(): Promise<void> {
    for (const row of store.inState('stopped')) {
      if (!store.files(row.infohash).some((f) => f.hidden === 1)) continue
      if (row.download_id !== null) {
        const download = db.prepare('SELECT state FROM downloads WHERE id = ?').get(row.download_id) as { state: string } | undefined
        if (download && download.state !== 'done') continue
      }
      await rm(join(paths.seeding, row.infohash), { recursive: true, force: true })
      db.prepare("UPDATE torrents SET seed_state = 'gone' WHERE infohash = ?").run(row.infohash)
    }
  }

  /** Seeding of one torrent is over: forget it in the helper (files stay), record why. */
  async function endSeeding(infohash: string, reason: StopReason, removeInHelper = true): Promise<void> {
    if (removeInHelper) await callQuietly('remove', { infohash })
    store.stop(infohash, reason)
    uploadBase.delete(infohash)
    lastPersist.delete(infohash)
    await sweepHidden()
  }

  // ── fetching ──────────────────────────────────────────────────────────────
  /** The torrent as bytes or a magnet link, whichever the release offers (a .torrent opens without waiting for peers). */
  async function resolveSource(
    release: Extract<DownloadJob['release'], { source: 'torrent' }>
  ): Promise<{ source: TorrentSource; magnet: string | null; file: Uint8Array | null }> {
    const isMagnet = (value: string | null): value is string => value !== null && value.trim().toLowerCase().startsWith('magnet:')
    const urls = [release.torrentUrl, release.magnet].filter((v): v is string => v !== null && !isMagnet(v))
    const magnet =
      [release.magnet, release.torrentUrl].find(isMagnet)?.trim() ??
      (release.infohash ? magnetFromHash(release.infohash, { name: release.rawName, private: release.private }) : null)
    let failure: MethodFailure | null = null
    for (const url of urls) {
      try {
        const response = await http.request({ url })
        if (response.status >= 200 && response.status < 300 && response.body.byteLength > 0)
          return { source: { type: 'torrentBase64', data: Buffer.from(response.body).toString('base64') }, magnet, file: response.body }
        failure = new MethodFailure('noSource', `The site answered ${response.status} for the torrent file`)
      } catch (error) {
        failure = new MethodFailure('network', `Could not download the torrent file: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    if (magnet) {
      if (failure) console.warn(`[torrent] torrent file of "${release.rawName}" from ${release.site} refused (${failure.message}); opening it by its magnet instead`)
      return { source: { type: 'magnet', uri: magnet }, magnet, file: null }
    }
    throw failure ?? new MethodFailure('noSource', 'The release has neither a magnet link nor a torrent file')
  }

  /** The details are known: pick the files, decide where they live and whether they seed, and record it. */
  async function prepare(
    job: DownloadJob,
    release: Extract<DownloadJob['release'], { source: 'torrent' }>,
    signal: AbortSignal,
    report: (p: MethodProgress) => void
  ): Promise<Plan> {
    // Getting the .torrent from the site, then waiting for peers to tell us what is in it (magnet).
    report({ progress: 0, stage: 'resolving' })
    const resolved = await resolveSource(release)
    if (signal.aborted) throw abortError(signal)
    await ensure()
    report({ progress: 0, stage: 'connecting' })
    const first = await call<Added>(
      'add',
      // Nothing selected: the probe only reads the file list and must not size files it will never fetch.
      { source: resolved.source, folder: job.workDir, files: [], paused: true, metadataTimeoutSecs: options.metadataTimeoutSecs ?? 120 },
      signal
    )
    const { infohash } = first
    const { matched, parts, missing } = matchFiles(first.files, job.items)
    if (missing.length > 0) {
      await callQuietly('remove', { infohash })
      throw missingFailure(missing)
    }
    const wanted = [...new Set([...matched.values(), ...[...parts.values()].flat()])].sort((a, b) => a - b)
    const bytes = first.files.filter((f) => wanted.includes(f.index)).reduce((sum, f) => sum + f.size, 0)

    // No await from here to store.begin: two music downloads must not both claim the last room.
    const mode = settings.get().seeding.mode
    let seed: Plan['seed'] = 'seed'
    let hidden = false
    if (mode === 'off') seed = 'off'
    else if (job.media === 'music') {
      // Music files get tagged at their destination, so their bytes stop matching the torrent:
      // the original is kept (and seeds) in the hidden folder while there is room for it.
      if (hiddenRoom(bytes, { private: first.private })) hidden = true
      else seed = 'hiddenCap'
    }
    const folder = hidden ? join(paths.seeding, infohash) : job.workDir
    store.begin(
      {
        infohash,
        downloadId: job.downloadId,
        name: first.name ?? release.rawName,
        site: release.site,
        private: first.private,
        magnet: resolved.magnet,
        torrentFile: resolved.file,
        addedAt: new Date(now()).toISOString()
      },
      first.files.map((f) => ({
        index: f.index,
        torrentPath: f.relativePath,
        size: f.size,
        selected: wanted.includes(f.index),
        hidden: hidden && wanted.includes(f.index),
        lossless: isLossless(f.relativePath)
      }))
    )
    uploadBase.set(infohash, 0)
    // A torrent the helper already had (a retry) may sit in another folder: start it afresh here.
    if (first.alreadyManaged || folder !== job.workDir) await call('remove', { infohash })
    return { infohash, folder, hidden, seed, files: wanted, selection: Object.fromEntries([...matched, ...parts]) }
  }

  /** Starts (or resumes) the plan's torrent in the helper. */
  async function attach(plan: Plan, signal: AbortSignal): Promise<void> {
    await ensure()
    const add = (source: TorrentSource) =>
      call<Added>('add', { source, folder: plan.folder, files: plan.files, paused: false }, signal)
    let added: Added
    try {
      added = await add({ type: 'cached', infohash: plan.infohash })
    } catch (error) {
      const row = store.row(plan.infohash)
      if (!(error instanceof HelperError) || error.code !== 'bad_source' || !row) throw error
      // The helper lost its copy of the .torrent: use the one we kept, or ask the swarm again.
      if (row.torrent_file) added = await add({ type: 'torrentBase64', data: Buffer.from(row.torrent_file).toString('base64') })
      else if (row.magnet) added = await add({ type: 'magnet', uri: row.magnet })
      else throw error
    }
    if (!added.alreadyManaged) uploadBase.set(plan.infohash, store.row(plan.infohash)?.uploaded_bytes ?? 0)
  }

  /** What a torrent is doing, in the words of the queue: no sharer and no byte yet is still "connecting", never 0 %. */
  function stageOf(t: TorrentStatus): Pick<MethodProgress, 'stage' | 'speed' | 'eta'> {
    if (t.state === 'checking') return { stage: 'preparing' }
    if (t.doneBytes <= 0 && t.downBytesPerSec <= 0) return { stage: 'connecting' }
    const left = Math.max(0, t.selectedBytes - t.doneBytes)
    return {
      stage: 'downloading',
      speed: t.downBytesPerSec > 0 ? t.downBytesPerSec : undefined,
      eta: t.downBytesPerSec > 0 && left > 0 ? left / t.downBytesPerSec : undefined
    }
  }

  /**
   * Resolves with the torrent's status once its selected files are complete. Rejects with noSource when not a
   * single byte has arrived for NO_START_MS (no one shares it), or none more for NO_PROGRESS_MS (its sharers
   * left), so the queue can move on to the next copy.
   */
  function waitFinished(plan: Plan, report: (p: MethodProgress) => void, signal: AbortSignal): Promise<TorrentStatus> {
    return new Promise<TorrentStatus>((resolvePromise, rejectPromise) => {
      const watch = stallWatch(now)
      const done = () => {
        statusListeners.delete(onStatus)
        crashListeners.delete(onCrash)
        signal.removeEventListener('abort', onAbort)
      }
      const onStatus = (torrents: TorrentStatus[]) => {
        const t = torrents.find((x) => x.infohash === plan.infohash)
        if (!t) return
        if (t.state === 'error') {
          done()
          rejectPromise(new HelperError(t.error?.code ?? 'internal', t.error?.message ?? 'The torrent failed'))
          return
        }
        if (t.finished && t.state !== 'checking' && t.state !== 'paused') {
          report({ progress: t.progress, ...stageOf(t), methodState: plan })
          done()
          resolvePromise(t)
          return
        }
        // Only a torrent asking for bytes can stall (not one checking its files on disk, nor paused).
        const started = t.doneBytes > 0
        const giveUpAt = watch(t.state === 'downloading', started, t.doneBytes)
        report({ progress: t.progress, ...stageOf(t), giveUpAt, methodState: plan })
        if (giveUpAt !== undefined && now() > giveUpAt) {
          done()
          void callQuietly('pause', { infohash: plan.infohash })
          rejectPromise(new MethodFailure('noSource', started ? 'Stuck: nothing more arrived, its sharers left' : 'Nothing started: no one is sharing this torrent'))
        }
      }
      const onCrash = () => {
        done()
        rejectPromise(new HelperError('exited', 'The torrent helper stopped'))
      }
      const onAbort = () => {
        done()
        rejectPromise(abortError(signal))
      }
      statusListeners.add(onStatus)
      crashListeners.add(onCrash)
      signal.addEventListener('abort', onAbort, { once: true })
      if (signal.aborted) onAbort()
    })
  }

  /** The torrent is whole: say where each item's file is and start (or skip) seeding. */
  async function complete(job: DownloadJob, plan: Plan): Promise<FetchedFile[]> {
    const detail = await call<TorrentStatus>('status', { infohash: plan.infohash })
    const files = detail.files ?? []
    const fetched = job.items.flatMap((item) =>
      [plan.selection[String(item.itemId)]].flat().map((index): FetchedFile => {
        const file = files.find((f) => f.index === index)
        if (!file?.path) throw new MethodFailure('notFoundOnDisk', `The torrent has no file for item ${item.itemId}`)
        return { itemId: item.itemId, path: file.path }
      })
    )
    store.setPaths(
      plan.infohash,
      files.filter((f) => f.selected && f.path).map((f) => ({ index: f.index, path: f.path }))
    )

    const mode = settings.get().seeding.mode
    if (plan.seed === 'seed' && mode !== 'off') {
      const startedAt = now()
      const uploaded = (uploadBase.get(plan.infohash) ?? 0) + detail.uploadedBytes
      store.startSeeding(plan.infohash, new Date(startedAt).toISOString(), detail.selectedBytes, uploaded)
      const limits = seedLimits({
        mode,
        hidden: plan.hidden,
        downloadedBytes: detail.selectedBytes,
        uploadedBytes: uploadBase.get(plan.infohash) ?? 0,
        startedAtMs: startedAt
      })
      await call('setLimits', { infohash: plan.infohash, limits })
    } else {
      // Seeding is off, or the hidden folder is full: the files are the app's to move, not to keep serving.
      await callQuietly('remove', { infohash: plan.infohash })
      uploadBase.delete(plan.infohash)
      store.stop(plan.infohash, plan.seed === 'hiddenCap' ? 'hiddenCap' : 'seedingOff')
    }
    void enforceSeeding().catch((error: unknown) => log('enforcing seeding failed', error))
    return fetched
  }

  async function fetch(job: DownloadJob, report: (p: MethodProgress) => void, signal: AbortSignal): Promise<FetchedFile[]> {
    if (job.release.source !== 'torrent') throw new MethodFailure('noSource', 'This release is not a torrent')
    const release = job.release
    let plan: Plan | null = null
    try {
      if (signal.aborted) throw abortError(signal)
      const saved = parsePlan(job.methodState)
      plan = saved && job.items.every((i) => String(i.itemId) in saved.selection) ? saved : null
      plan ??= await prepare(job, release, signal, report)
      report({ progress: 0, stage: 'connecting', methodState: plan })
      // One look at the head of the first file decides the whole copy, once per fetch (not again after a helper restart).
      let checkHead = job.checkHead

      let restarts = 0
      for (;;) {
        // Listening starts before the torrent does: a crash right after `add` answers must not go unnoticed.
        const attempt = new AbortController()
        const attemptSignal = AbortSignal.any([signal, attempt.signal])
        let checking = false
        let lastProgress = 0
        try {
          const finished = waitFinished(
            plan,
            (p) => {
              lastProgress = p.progress
              // The stall rule keeps running while the head is checked; only the words change.
              report(checking ? { progress: p.progress, stage: 'checking', giveUpAt: p.giveUpAt, methodState: p.methodState } : p)
            },
            attemptSignal
          )
          finished.catch(() => {})
          await attach(plan, signal)
          const check = checkHead
          if (check) {
            checking = true
            report({ progress: lastProgress, stage: 'checking', methodState: plan })
            const head = join(job.workDir, `.head-${job.items[0]!.itemId}.peek`)
            const peek = new AbortController()
            const peekSignal = AbortSignal.any([attemptSignal, peek.signal])
            const { infohash } = plan
            try {
              await mkdir(job.workDir, { recursive: true })
              // librqbit fetches the pieces just ahead of a reader first, so the head comes before the rest.
              const args: ReadHeadArgs = { infohash, fileIndex: [plan.selection[String(job.items[0]!.itemId)]!].flat()[0]!, bytes: PEEK_BYTES, path: head }
              const judged = call('readHead', args, peekSignal).then(() => check(head, peekSignal))
              // A stall, crash or torrent error ends the wait; the torrent finishing early does not skip the look.
              await Promise.race([judged, finished.then(() => new Promise<never>(() => {}))])
            } catch (error) {
              if (error instanceof MethodFailure || error instanceof CopyQuestion) void callQuietly('pause', { infohash })
              throw error
            } finally {
              peek.abort()
              await rm(head, { force: true })
            }
            checking = false
            checkHead = undefined
          }
          await finished
          return await complete(job, plan)
        } catch (error) {
          if (isAbortError(error) || signal.aborted) {
            if (plan) void callQuietly('pause', { infohash: plan.infohash })
            throw abortError(signal)
          }
          if (!(error instanceof HelperError) || error.code !== 'exited') throw error
          // The app is quitting: nobody is waiting for an answer, and nothing may be written afterwards.
          if (stopped) return await new Promise<FetchedFile[]>(() => {})
          if (++restarts > MAX_RESTARTS) throw new MethodFailure('unknown', 'The torrent helper keeps stopping')
          await sleep(Math.min((options.restartDelayMs ?? 1000) * 2 ** (restarts - 1), MAX_BACKOFF_MS))
        } finally {
          attempt.abort()
        }
      }
    } catch (error) {
      throw asFailure(error)
    }
  }

  async function discard(job: DownloadJob): Promise<void> {
    const infohashes = new Set(store.byDownload(job.downloadId).map((r) => r.infohash))
    const saved = parsePlan(job.methodState)
    if (saved) infohashes.add(saved.infohash)
    for (const infohash of infohashes) {
      if (client.running) await callQuietly('remove', { infohash, deleteFiles: true })
      await rm(join(paths.seeding, infohash), { recursive: true, force: true })
      uploadBase.delete(infohash)
      lastPersist.delete(infohash)
      store.drop(infohash)
    }
  }

  // ── after the queue placed the files ──────────────────────────────────────
  async function relocate(downloadId: number, moves: { from: string; to: string }[], opts: { hidden?: boolean } = {}): Promise<void> {
    for (const row of store.byDownload(downloadId)) {
      if (row.seed_state !== 'seeding') continue
      const files = store.files(row.infohash)
      const updates: { index: number; path: string }[] = []
      for (const move of moves) {
        const file = files.find((f) => f.current_path !== null && samePath(f.current_path, move.from))
        if (file) updates.push({ index: file.file_index, path: move.to })
      }
      if (updates.length === 0) continue
      if (client.running) {
        try {
          await call('relocate', { infohash: row.infohash, files: updates })
        } catch (error) {
          // A helper that no longer knows the torrent is restored later from the recorded paths.
          if (!(error instanceof HelperError) || (error.code !== 'not_found' && error.code !== 'exited')) throw error
        }
      }
      store.setPaths(row.infohash, updates)
      if (opts.hidden !== undefined) {
        const flag = db.prepare('UPDATE torrent_files SET hidden = ? WHERE infohash = ? AND file_index = ?')
        for (const u of updates) flag.run(opts.hidden ? 1 : 0, row.infohash, u.index)
      }
    }
  }

  async function afterPlaced(job: DownloadJob, placed: PlacedFile[]): Promise<void> {
    // A kept original keeps seeding where it is (the hidden folder); everything else follows its new
    // name. A music file moved out of the hidden folder unchanged now seeds from the music folder.
    await relocate(
      job.downloadId,
      placed.filter((p) => !p.kept).map((p) => ({ from: p.from, to: p.to })),
      { hidden: false }
    )
    void enforceSeeding().catch((error: unknown) => log('enforcing seeding failed', error))
  }

  function sharesFile(downloadId: number, path: string): boolean {
    return store.byDownload(downloadId).some((row) => row.seed_state === 'seeding' && store.files(row.infohash).some((f) => f.current_path === path))
  }

  async function stopSeeding(downloadId: number, opts: { deleteFiles?: boolean } = {}): Promise<void> {
    for (const row of store.byDownload(downloadId)) {
      if (row.seed_state === 'stopped' || row.seed_state === 'gone') continue
      if (client.running) await callQuietly('remove', { infohash: row.infohash, deleteFiles: opts.deleteFiles === true })
      store.stop(row.infohash, 'user')
      uploadBase.delete(row.infohash)
      lastPersist.delete(row.infohash)
    }
    await sweepHidden()
  }

  // ── seeding upkeep ────────────────────────────────────────────────────────
  function limitsOf(row: TorrentRow, files: TorrentFileRow[], mode: SeedingSettings['mode']) {
    return seedLimits({
      mode,
      hidden: files.some((f) => f.hidden === 1),
      downloadedBytes: row.downloaded_bytes,
      uploadedBytes: uploadBase.get(row.infohash) ?? row.uploaded_bytes,
      startedAtMs: row.seed_started_at ? Date.parse(row.seed_started_at) : now()
    })
  }

  /** ratio / time reached according to what is recorded (covers the time the helper was not running). */
  function limitReason(row: TorrentRow, files: TorrentFileRow[], uploadedTotal: number): StopReason | null {
    const hidden = files.some((f) => f.hidden === 1)
    if (uploadedTotal >= row.downloaded_bytes) return 'ratio'
    const started = row.seed_started_at ? Date.parse(row.seed_started_at) : now()
    return now() >= started + (hidden ? HIDDEN_SEED_DAYS : SEED_DAYS) * DAY_MS ? 'time' : null
  }

  async function enforce(): Promise<void> {
    const mode = settings.get().seeding.mode
    const rows = store.inState('seeding')
    let live = new Map<string, TorrentStatus>()
    if (client.running && rows.length > 0) {
      try {
        live = new Map((await call<TorrentStatus[]>('list')).map((t) => [t.infohash, t]))
      } catch (error) {
        log('listing torrents failed', error)
      }
    }
    for (const row of rows) {
      const files = store.files(row.infohash).filter((f) => f.selected === 1)
      const t = live.get(row.infohash)
      let reason: StopReason | null = null
      if (mode === 'off') reason = 'seedingOff'
      else if (files.length === 0 || (await anyMissing(files))) reason = 'fileGone'
      else if (t?.state === 'error') reason = 'recheckFailed'
      else if (mode === 'default') {
        const total = (uploadBase.get(row.infohash) ?? row.uploaded_bytes) + (t && uploadBase.has(row.infohash) ? t.uploadedBytes : 0)
        reason = limitReason(row, files, uploadBase.has(row.infohash) ? total : row.uploaded_bytes)
      }
      if (reason) {
        await endSeeding(row.infohash, reason)
        continue
      }
      if (t) {
        persistUploaded(t, true)
        // The user may have changed the seeding choice since the limits were set.
        await callQuietly('setLimits', { infohash: row.infohash, limits: limitsOf(row, files, mode) })
      }
    }
    await sweepHidden()
  }

  /** The cheap "moved away" check: some kept file no longer exists at its recorded path. */
  const anyMissing = async (files: TorrentFileRow[]): Promise<boolean> => {
    for (const f of files) {
      if (!f.current_path) return true
      const present = await stat(f.current_path).then(
        () => true,
        () => false
      )
      if (!present) return true
    }
    return false
  }

  function enforceSeeding(): Promise<void> {
    enforcing ??= enforce().finally(() => {
      enforcing = null
    })
    return enforcing
  }

  // ── restoring seeding after a restart ─────────────────────────────────────
  /** Polls until the helper is done checking the torrent against the disk. */
  async function checked(infohash: string): Promise<TorrentStatus> {
    for (;;) {
      const status = await call<TorrentStatus>('status', { infohash })
      if (status.state !== 'checking') return status
      await sleep(CHECK_POLL_MS)
    }
  }

  /**
   * Pieces lost for being shared with a file the app does not keep (or that is not ours): at most
   * one piece per place where a kept file touches a file it does not keep.
   */
  function toleratedLoss(all: TorrentFileRow[], pieceLength: number): number {
    let edges = 0
    for (let i = 0; i < all.length; i++) {
      if (all[i]!.selected !== 1) continue
      if (i > 0 && all[i - 1]!.selected !== 1) edges++
      if (i < all.length - 1 && all[i + 1]!.selected !== 1) edges++
    }
    return edges * pieceLength
  }

  async function restoreOne(row: TorrentRow): Promise<void> {
    const infohash = row.infohash
    const all = store.files(infohash)
    const files = all.filter((f) => f.selected === 1)
    const mode = settings.get().seeding.mode
    if (mode === 'off') return endSeeding(infohash, 'seedingOff', false)
    if (files.length === 0 || (await anyMissing(files))) return endSeeding(infohash, 'fileGone', false)

    uploadBase.set(infohash, row.uploaded_bytes)
    const limits = mode === 'default' ? limitsOf(row, files, 'default') : null
    const spent = mode === 'default' ? limitReason(row, files, row.uploaded_bytes) : null
    if (spent) return endSeeding(infohash, spent, false)

    const overrides = files.map((f) => ({ index: f.file_index, path: f.current_path! }))
    // Anything the helper creates for files we do not keep lands in a scratch folder, never next to the user's files.
    const folder = join(stateDir, 'scratch', infohash)
    await mkdir(folder, { recursive: true })
    const add = (source: TorrentSource, selected: number[], paused: boolean) =>
      call<Added>('add', { source, folder, files: selected, paused, pathOverrides: overrides, ...(limits ? { limits } : {}) })
    const indexes = files.map((f) => f.file_index)
    try {
      try {
        await add({ type: 'cached', infohash }, indexes, true)
      } catch (error) {
        if (!(error instanceof HelperError) || error.code !== 'bad_source') throw error
        if (row.torrent_file) await add({ type: 'torrentBase64', data: Buffer.from(row.torrent_file).toString('base64') }, indexes, true)
        else if (row.magnet) await add({ type: 'magnet', uri: row.magnet }, indexes, true)
        else throw error
      }
    } catch (error) {
      log(`cannot restore ${infohash}`, error)
      return endSeeding(infohash, error instanceof HelperError && error.code === 'io' ? 'fileGone' : 'recheckFailed', false)
    }

    const status = await checked(infohash)
    const missing = status.selectedBytes - status.doneBytes
    if (status.state === 'error' || (!status.finished && missing > toleratedLoss(all, status.pieceLength))) {
      // The data on disk is not what the torrent says: stop serving it, and never fetch over it.
      await callQuietly('remove', { infohash })
      return endSeeding(infohash, 'recheckFailed', false)
    }
    // Verified. From here the helper only serves what is on disk: nothing is selected, so it can never download into kept files.
    await add({ type: 'cached', infohash }, [], false)
  }

  async function restore(): Promise<void> {
    for (const row of store.inState('seeding')) {
      if (stopped || !client.running) return
      try {
        await restoreOne(row)
      } catch (error) {
        log(`restoring ${row.infohash} failed`, error)
      }
    }
  }

  // ── lifecycle ─────────────────────────────────────────────────────────────
  async function start(): Promise<void> {
    stopped = false
    hourly ??= setInterval(() => void enforceSeeding().catch((error: unknown) => log('enforcing seeding failed', error)), HOURLY_MS)
    hourly.unref()
    unsubscribe ??= deps.events.subscribe((event) => {
      if (event !== 'settings.changed') return
      void enforceSeeding().catch((error: unknown) => log('enforcing seeding failed', error))
    })
    // Nothing is running unless something still seeds: debrid users never need the helper.
    if (store.inState('seeding').length === 0) return
    try {
      await ensure()
    } catch (error) {
      log('the torrent helper is not available; seeding is paused', error)
    }
  }

  async function stop(): Promise<void> {
    stopped = true
    clearInterval(hourly ?? undefined)
    hourly = null
    unsubscribe?.()
    unsubscribe = null
    if (client.running) {
      try {
        const live = await call<TorrentStatus[]>('list')
        for (const t of live) persistUploaded(t, true)
      } catch {
        // Quitting anyway.
      }
    }
    await client.stop(options.stopGraceMs ?? 5000)
  }

  return {
    kind: 'torrent',
    fetch,
    discard,
    afterPlaced,
    start,
    stop,
    enforceSeeding,
    relocate,
    stopSeeding,
    sharesFile,
    hiddenRoom
  }
}
