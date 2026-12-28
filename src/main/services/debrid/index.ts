// Real-Debrid / AllDebrid (slice: debrid). Key check, then the DownloadMethod: put the magnet or
// .torrent on the user's account, wait for the service to have it (polling every 10 s, choosing the
// files on Real-Debrid), unrestrict each wanted file's link and download it with several
// connections, resuming from saved ranges. When the queue asks (job.checkHead), the head of the first
// file is fetched alone and judged before the rest. A downloaded torrent stays on the account about a month
// (cleanup()); AllDebrid's 1000-torrent cap is kept clear by removing the oldest finished early.
// The remote half of the progress bar is 0–50 %, the download to the computer 50–100 %; when the
// service already had the files, the download alone is 0–100 %.
import { rm, stat } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import type { DebridCheck, DebridServiceId, DownloadStage } from '@shared/types'
import type { ServiceDeps } from '../deps'
import type { DebridRenewal } from '../settings'
import {
  CopyQuestion,
  MethodFailure,
  stallWatch,
  type DownloadJob,
  type DownloadMethod,
  type FetchedFile,
  type MethodProgress
} from '../downloads/types'
import { PEEK_BYTES } from '../downloads/timestamps'
import { magnetFromHash } from '../downloads/magnet'
import { createAllDebrid } from './alldebrid'
import { defaultFileFetch, downloadFile, downloadHead, removeFile, type DownloadOptions, type FileFetch } from './download'
import { abortError, ApiFailure, checkReason, isAbort, toMethodFailure } from './failure'
import { assignFiles, safeRelativePath } from './files'
import { createLedger } from './ledger'
import type { DebridProvider, ReadyFile } from './provider'
import { createRealDebrid } from './realdebrid'
import { createKeyRenewer, fixedKey } from './realdebridToken'

export interface DebridService extends DownloadMethod {
  kind: 'debrid'
  /** On success also stores the key (debridKey secret), with what renews it if anything does, and the account in settings. */
  checkKey(service: DebridServiceId, apiKey: string, renewal?: DebridRenewal): Promise<DebridCheck>
  /** Removes torrents older than about a month from the account. */
  cleanup(): Promise<void>
}

/** Timings and transport; tests replace them, the app uses the defaults. */
export interface DebridOptions {
  /** Moves the bytes of unrestricted links (default: global fetch). */
  fetch?: FileFetch
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  now?: () => number
  /** Between two looks at the service's status. Default 10 s (SPEC: poll every 10 s). */
  pollMs?: number
  /** Between choosing Real-Debrid's files and the first look afterwards. */
  settleMs?: number
  /** Between two looks at a delayed AllDebrid link. Default 5 s (their docs: 5 s or more). */
  delayedPollMs?: number
  /** Connections per file. Default 4. */
  connections?: number
  /** Largest byte range per request. Default 32 MiB. */
  chunkBytes?: number
  /** Failed attempts in a row before a download step gives up. Default 4. */
  retries?: number
  /** A connection silent this long is dropped and asked again. Default 60 s. */
  hangMs?: number
  /** Bytes of the first video looked at before downloading the rest. Default PEEK_BYTES. */
  peekBytes?: number
}

/** A torrent on the account is removed this long after it was added (SPEC: about a month). */
const KEEP_MS = 30 * 24 * 3600_000
/** The service's side takes longer than this = give up (AllDebrid's own limit). */
const MAX_REMOTE_MS = 72 * 3600_000
/** "Busy" answers (too many active torrents, slow down) are waited out for this long. */
const BUSY_WAIT_MS = 30 * 60_000
/** AllDebrid refuses new magnets at 1000; start removing finished ones this far below. */
const ALLDEBRID_CAP = 1000
const ALLDEBRID_MARGIN = 50
const PROGRESS_EVERY_MS = 500

/** What this method saves in downloads.method_state between runs. */
interface RemoteState {
  v: 1
  service: DebridServiceId
  remoteId: string
  /** Did the service already have the files? null until seen. Decides the progress bar's shape. */
  cached: boolean | null
}

function readState(raw: unknown, service: DebridServiceId): RemoteState | null {
  if (typeof raw !== 'object' || raw === null) return null
  const s = raw as Partial<RemoteState>
  return s.v === 1 && s.service === service && typeof s.remoteId === 'string' && s.remoteId !== ''
    ? { v: 1, service, remoteId: s.remoteId, cached: typeof s.cached === 'boolean' ? s.cached : null }
    : null
}

export function createDebridService(deps: ServiceDeps, options: DebridOptions = {}): DebridService {
  const { db, http, settings } = deps
  const fileFetch = options.fetch ?? defaultFileFetch
  const sleep = options.sleep ?? ((ms: number, signal?: AbortSignal) => delay(ms, undefined, { signal }))
  const now = options.now ?? Date.now
  const pollMs = options.pollMs ?? 10_000
  const settleMs = options.settleMs ?? 1500
  const delayedPollMs = options.delayedPollMs ?? 5000
  const peekBytes = options.peekBytes ?? PEEK_BYTES
  const ledger = createLedger(db, () => new Date(now()))
  const renewable = createKeyRenewer(http, settings, now)

  /** `keys`: renews the stored key; a key being checked stays as it is. */
  function provider(service: DebridServiceId, apiKey: string, signal?: AbortSignal, keys = fixedKey(apiKey)): DebridProvider {
    return service === 'realdebrid'
      ? createRealDebrid(http, keys)
      : createAllDebrid(http, apiKey, { sleep: (ms) => sleep(ms, signal), delayedPollMs, signal })
  }

  function stored(): { service: DebridServiceId; key: string } {
    const key = settings.secret('debridKey')
    if (!key) throw new MethodFailure('serviceRefused', 'No debrid key is set up')
    return { service: settings.get().debrid.service, key }
  }

  async function run(job: DownloadJob, report: (p: MethodProgress) => void, signal: AbortSignal): Promise<FetchedFile[]> {
    const { service, key } = stored()
    const api = provider(service, key, signal, renewable(key))
    const parts = ledger.parts(job.downloadId)
    let state = readState(job.methodState, service)
    let restarted = false

    const send = (progress: number, stage: DownloadStage, speed?: number, eta?: number, giveUpAt?: number): void =>
      report({ progress, stage, speed, eta, giveUpAt, methodState: state })

    /** Waits out "busy" answers instead of failing a download that only needs a moment. */
    async function patiently<T>(op: () => Promise<T>): Promise<T> {
      const started = now()
      for (;;) {
        try {
          return await op()
        } catch (error) {
          if (!(error instanceof ApiFailure && error.kind === 'busy') || now() - started > BUSY_WAIT_MS) throw error
          await sleep(pollMs, signal)
        }
      }
    }

    async function makeRoomOnAllDebrid(): Promise<void> {
      const excess = (await api.accountSize()) - (ALLDEBRID_CAP - ALLDEBRID_MARGIN) + 1
      if (excess <= 0) return
      for (const old of ledger.oldestFinished('alldebrid', excess)) {
        await api.remove(old.remoteId)
        ledger.markRemoved('alldebrid', old.remoteId)
      }
    }

    async function addRemote(): Promise<RemoteState> {
      const release = job.release
      if (release.source !== 'torrent') throw new MethodFailure('noSource', 'This grab is not a torrent')
      send(0, 'resolving')
      if (service === 'alldebrid') await makeRoomOnAllDebrid()
      const hashMagnet = release.infohash ? magnetFromHash(release.infohash, { name: release.rawName, private: release.private }) : null
      const added = await patiently(async () => {
        if (release.magnet) return api.addMagnet(release.magnet)
        if (release.torrentUrl) {
          // A site that refuses the .torrent (YTS mirrors answer 403 to non-browsers) is no dead end when the hash is known.
          let refused: string
          let file: Uint8Array | null = null
          try {
            const response = await http.request({ url: release.torrentUrl })
            if (response.status === 200 && response.body.length > 0) file = response.body
            refused = `HTTP ${response.status}`
          } catch (error) {
            if (isAbort(error) || !hashMagnet) throw error
            refused = error instanceof Error ? error.message : String(error)
          }
          if (file) return api.addTorrentFile(file, `${release.infohash ?? 'release'}.torrent`)
          if (!hashMagnet) throw new MethodFailure('noSource', `The torrent file could not be fetched (${refused})`)
          console.warn(`[debrid] torrent file of "${release.rawName}" from ${release.site} refused (${refused}); adding it by its hash instead`)
        }
        if (hashMagnet) return api.addMagnet(hashMagnet)
        throw new MethodFailure('noSource', 'The release has no magnet link or torrent file')
      })
      ledger.record(service, added.remoteId, job.downloadId, release.infohash)
      state = { v: 1, service, remoteId: added.remoteId, cached: service === 'alldebrid' ? added.ready : null }
      send(0, 'connecting')
      return state
    }

    /** Polls until the service has the wanted files; returns their links. */
    async function waitUntilReady(): Promise<ReadyFile[]> {
      let remote = state ?? (await addRemote())
      const began = now()
      const watch = stallWatch(now)
      for (;;) {
        if (signal.aborted) throw abortError(signal)
        let status
        try {
          status = await api.status(remote.remoteId)
        } catch (error) {
          // Deleted from the account while we were away: start again once.
          if (error instanceof ApiFailure && error.kind === 'notFound' && !restarted) {
            restarted = true
            state = null
            remote = await addRemote()
            continue
          }
          throw error
        }
        if (status.state === 'choose') {
          await api.select(remote.remoteId, [...assignFiles(job.items, status.files).values()].flat())
          await sleep(settleMs, signal)
          continue
        }
        if (status.state === 'ready') {
          if (remote.cached === null) remote = state = { ...remote, cached: true }
          return status.files
        }
        if (remote.cached !== false) remote = state = { ...remote, cached: false }
        // Idle = the service is still looking for sharers; progress that stops growing = its sharers left.
        const giveUpAt = watch(true, !status.idle, status.progress)
        send(0.5 * status.progress, status.idle || status.progress === 0 ? 'connecting' : 'toService', undefined, undefined, giveUpAt)
        if (giveUpAt !== undefined && now() > giveUpAt)
          throw new MethodFailure('noSource', status.idle ? 'Nothing started on the service: no one is sharing this torrent' : 'Stuck on the service: nothing more arrived, its sharers left')
        if (now() - began > MAX_REMOTE_MS) throw new MethodFailure('noSource', 'The service took more than 72 hours')
        await sleep(pollMs, signal)
      }
    }

    const files = await waitUntilReady()
    const assigned = assignFiles(job.items, files)
    // In job order, so the head looked at below is the first wanted video's, before any full download.
    const wanted = job.items.flatMap((item) => assigned.get(item.itemId)!.map((file) => [item.itemId, file] as const))
    const cached = state?.cached === true
    const base = cached ? 0 : 0.5
    const span = cached ? 1 : 0.5
    const totalBytes = wanted.reduce((sum, [, file]) => sum + file.bytes, 0)
    let finishedBytes = 0
    let lastReport = now()
    let lastBytes = 0
    let speed = 0
    /** Reports the download from our side; the stage stays "getting the link" until the first byte arrives. */
    const local = (done: number, force: boolean): void => {
      const at = now()
      if (!force && at - lastReport < PROGRESS_EVERY_MS) return
      if (!force && at > lastReport && done >= lastBytes) {
        const instant = ((done - lastBytes) / (at - lastReport)) * 1000
        speed = speed === 0 ? instant : 0.7 * speed + 0.3 * instant
      }
      lastReport = at
      lastBytes = done
      const progress = base + span * (totalBytes > 0 ? Math.min(1, done / totalBytes) : 0)
      if (done <= 0) send(progress, 'resolving')
      else send(progress, 'downloading', speed > 0 ? speed : undefined, speed > 0 && totalBytes > done ? (totalBytes - done) / speed : undefined)
    }
    local(0, true)

    const transfer: DownloadOptions = {
      fetch: fileFetch,
      store: parts,
      connections: options.connections ?? 4,
      chunkBytes: options.chunkBytes ?? 32 * 1024 * 1024,
      retries: options.retries ?? 4,
      hangMs: options.hangMs ?? 60_000,
      sleep: (ms, s) => sleep(ms, s),
      now,
      onProgress: (done) => local(finishedBytes + done, false)
    }
    // One look at the first file decides the whole copy.
    let checkHead = job.checkHead
    const fetched: FetchedFile[] = []
    for (const [itemId, file] of wanted) {
      const check = checkHead
      checkHead = undefined
      const dest = join(job.workDir, safeRelativePath(file.path))
      const have = await stat(dest).then(
        (s) => s.size,
        () => null
      )
      if (have !== null && (file.bytes === 0 || have === file.bytes)) {
        finishedBytes += have
        fetched.push({ itemId, path: dest })
        local(finishedBytes, true)
        continue
      }
      const { url } = await patiently(() => api.unrestrict(file.link))
      if (check) {
        send(base, 'checking')
        const head = join(job.workDir, `.head-${itemId}.peek`)
        try {
          // A host that ignores Range cannot hand over the head alone: the copy goes on unjudged.
          if (await downloadHead(url, head, peekBytes, transfer, signal)) await check(head, signal)
        } finally {
          await rm(head, { force: true })
        }
        local(finishedBytes, true)
      }
      await downloadFile(url, dest, transfer, signal)
      finishedBytes += file.bytes > 0 ? file.bytes : (await stat(dest)).size
      fetched.push({ itemId, path: dest })
      local(finishedBytes, true)
    }
    if (state) ledger.markFinished(service, state.remoteId)
    return fetched
  }

  return {
    kind: 'debrid',

    async checkKey(service, apiKey, renewal): Promise<DebridCheck> {
      const key = apiKey.trim()
      let account
      try {
        account = await provider(service, key).account()
      } catch (error) {
        return { ok: false, reason: checkReason(error) }
      }
      if (!account.premium) return { ok: false, reason: 'expired' }
      settings.setDebridKey(key, renewal ?? null)
      settings.update({
        debrid: { service, account: { username: account.username, premiumUntil: account.premiumUntil, checkedAt: new Date(now()).toISOString() } }
      })
      return { ok: true, username: account.username, premiumUntil: account.premiumUntil }
    },

    async fetch(job, report, signal) {
      try {
        return await run(job, report, signal)
      } catch (error) {
        if (signal.aborted) throw abortError(signal)
        // The copy question waits on the person, like a pause: never a failure.
        if (isAbort(error) || error instanceof CopyQuestion) throw error
        throw toMethodFailure(error)
      }
    },

    async discard(job) {
      const parts = ledger.parts(job.downloadId)
      await Promise.all(parts.paths().map(removeFile))
      parts.clearAll()
      // Everything this job fetched lives in its own folder.
      if (job.workDir && isAbsolute(job.workDir) && parse(job.workDir).root !== job.workDir)
        await rm(job.workDir, { recursive: true, force: true })
      const key = settings.secret('debridKey')
      const { service } = settings.get().debrid
      const state = readState(job.methodState, service)
      if (!state || !key) return
      try {
        await provider(service, key, undefined, renewable(key)).remove(state.remoteId)
        ledger.markRemoved(service, state.remoteId)
      } catch {
        // Left on the account; the monthly cleanup removes it.
      }
    },

    async cleanup() {
      const key = settings.secret('debridKey')
      if (!key) return
      const { service } = settings.get().debrid
      const api = provider(service, key, undefined, renewable(key))
      for (const old of ledger.addedBefore(service, new Date(now() - KEEP_MS).toISOString())) {
        try {
          await api.remove(old.remoteId)
          ledger.markRemoved(service, old.remoteId)
        } catch (error) {
          // Unreachable service: try again next time. A refusal on one torrent must not block the rest.
          if (error instanceof Error && 'code' in error && (error as { code: unknown }).code === 'NETWORK') return
        }
      }
    }
  }
}
