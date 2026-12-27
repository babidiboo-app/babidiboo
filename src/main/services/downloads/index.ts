// Downloads queue (slice: downloads). Owns the downloads / download_items / history tables:
// one row per grab, one-by-one order with a small number of parallel slots, user pause, retry,
// clear, the hidden work folder, naming + moving into the media folders through ../files, and
// the Downloaded flags (history). Everything survives a restart: rows live in SQLite, a run that
// was cut off is simply started again (methods resume from the state they saved), and a move cut
// short is finished before anything else.
import { mkdir, rm } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import nodePath, { dirname, join, parse as parsePath, type PlatformPath } from 'node:path'
import { targetKey } from '@shared/downloadTargets'
import { AppError } from '@shared/errors'
import { musicLosslessAllowed, type DownloadMethodKind, type DownloadItemRef, type DownloadRow, type DownloadStage, type DownloadState, type FailureCode, type GrabTarget, type LanguageRequest, type MediaKind, type ZlibraryLimitAnswer } from '@shared/types'
import { transaction } from '../../db/database'
import { describeError } from '../../app/logFile'
import { isInside } from '../../app/paths'
import type { ServiceDeps } from '../deps'
import type { AudioFinisher } from '../audio/finish'
import { naming as defaultNaming, type Naming } from '../files'
import { createFileMover, errnoCode, pathExists as exists, type ItemMover } from '../files/mover'
import { parseTitle, type ParsedTitle } from '../releases'
import { assertNameable, pickNaming, relativeName, type ItemNaming, type NamedItem } from './names'
import { locateFfmpeg } from '../audio/ffmpeg'
import { runProcess } from '../audio/process'
import { createTrackKeeper, type TrackKeeperOptions } from './keepTracks'
import { createPictureFixer } from './fixTimestamps'
import {
  CopyQuestion,
  DailyLimit,
  MethodFailure,
  type ChosenRelease,
  type DownloadJob,
  type DownloadMethod,
  type DownloadsService,
  type EnqueueRequest,
  type FetchedFile,
  type MethodProgress,
  type MusicFallback,
  type MusicFallbackAnswer,
  type PlacedFile
} from './types'

export type { DownloadsService } from './types'

export interface DownloadsOptions {
  /** How many rows download at once. Default 2. */
  concurrency?: number
  naming?: Naming
  mover?: ItemMover
  parse?: (raw: string) => ParsedTitle
  /** Converts and tags torrent / debrid music before it is placed (SPEC "Music — Auto setup"). Without it music is placed as fetched. */
  audio?: AudioFinisher
  /** Waits before a row that failed to reach its service starts again by itself. Default NETWORK_RETRY_MS. */
  networkRetryMs?: readonly number[]
  /**
   * Finds another copy (torrent / debrid) of the songs a failed YouTube Music row did not deliver (SPEC "Music —
   * when YouTube Music fails"). Without it a YouTube Music failure fails the row.
   */
  musicFallback?: MusicFallback
  /**
   * Whether a direct torrent would show the person's address now (no VPN seen). Asked before a row that started on
   * another method moves to a direct torrent, which nobody agreed to. Without it such a row just starts.
   */
  vpnWarns?: () => Promise<boolean>
  /**
   * Offers to keep only some languages of finished films and episodes (SPEC › Keeping only some languages), with
   * the torrents that may still share those files. Without it rows never offer it.
   */
  tracks?: Pick<TrackKeeperOptions, 'sharing' | 'run' | 'ffmpeg'>
}

export interface DownloadsQueue extends DownloadsService {
  /** Resolves when startup recovery is over and nothing is running (tests, orderly shutdown). */
  settled(): Promise<void>
}

/** Rows show at most four updates a second each (shared/ipc/events.ts), and progress moves in 1 % steps. */
const EMIT_EVERY_MS = 250
const PROGRESS_STEP = 0.01
/** Speed and time left move without the percentage moving: they are sent again at most this often. */
const REFRESH_SPEED_MS = 2000
/** A row that has started and has not heard from its method yet: the first thing every route does is get a link. */
const FIRST_STAGE: DownloadStage = 'resolving'
const LIVE_STATES = "('waiting', 'downloading', 'paused')"
/**
 * A row whose method could not reach its service (a network blip, private DNS down for a moment)
 * starts again by itself after these waits, staying Downloading meanwhile; only then does it fail.
 * Methods resume from their saved state, so a retry redoes nothing that already worked.
 */
const NETWORK_RETRY_MS: readonly number[] = [5000, 15_000]
/** Films and series: the share of the bar fetching the files fills; their language step fills the rest (SPEC › Downloads tab). */
const FILES_SHARE = 0.9

interface DownloadRecord {
  id: number
  title: string
  media: MediaKind
  target: string
  method: DownloadMethodKind
  release: string | null
  fallbacks: string | null
  state: DownloadState
  progress: number
  stage: DownloadStage | null
  asked: string | null
  artwork: string | null
  failure: FailureCode | null
  method_state: string | null
  dest_path: string | null
  service: DownloadRow['service']
  created_at: string
  finished_at: string | null
  original_language: string | null
  languages: string | null
  tracks_state: string | null
  tracks_failure: string | null
  tracks_extra: string | null
  tracks_snoozed_until: number | null
  /** An Interactive pick: its other copies are only taken once the person chose "Use another copy". */
  hand_picked: number
  timing_answer: 'switch' | 'keep' | null
  /** 'ask': paused on the broken-copy question; 'checked': the copy's head was found fine or kept; 'fixFailed': a file could not be re-encoded. */
  timing_state: 'ask' | 'checked' | 'fixFailed' | null
  /** 1: paused on the daily-limit question (log in or not). */
  login_asked: number
}

type ItemState = 'pending' | 'fetching' | 'fetched' | 'moving' | 'done' | 'failed' | 'skipped'

interface ItemRecord {
  id: number
  download_id: number
  item_kind: 'movie' | 'episode' | 'song' | 'book'
  tmdb_id: number | null
  season: number | null
  episode: number | null
  recording_id: string | null
  album_id: string | null
  book_id: string | null
  volume: number | null
  title: string
  file_index: number | null
  source_path: string | null
  dest_path: string | null
  state: ItemState
  naming: string | null
}

/** One running row. `stop` says why its fetch was aborted: the row's state then belongs to pause/cancel. */
interface Run {
  controller: AbortController
  stop: 'pause' | 'cancel' | null
  /** Only finish interrupted moves; never start fetching (rows left paused or waiting at a crash). */
  movesOnly: boolean
  live: MethodProgress | null
  dirty: boolean
  /** The daily-limit answer given while this row was running: it counts for this row too if it hits the limit. */
  loginAnswer: ZlibraryLimitAnswer | null
  promise: Promise<void>
}

interface Throttle {
  lastAt: number
  emittedProgress: number
  emittedStage: DownloadStage | null | undefined
  emittedGiveUpAt: number | undefined
  emittedAt: number
  timer: NodeJS.Timeout | undefined
}

const ERRNO_FAILURES: Record<string, FailureCode> = {
  ENOSPC: 'diskFull',
  EDQUOT: 'diskFull',
  ENOENT: 'notFoundOnDisk',
  ECONNRESET: 'network',
  ECONNREFUSED: 'network',
  ENOTFOUND: 'network',
  ETIMEDOUT: 'network',
  EAI_AGAIN: 'network',
  ENETUNREACH: 'network',
  EPRIVATEDNS: 'privateDns'
}

/** The reason a known failure gives, or undefined for an unexpected one. */
function reasonOf(error: unknown): FailureCode | undefined {
  if (error instanceof MethodFailure) return error.code
  const code = errnoCode(error)
  return code ? ERRNO_FAILURES[code] : undefined
}

function failureOf(error: unknown): FailureCode {
  const known = reasonOf(error)
  if (known) return known
  console.error('[downloads] unexpected failure', error)
  return 'unknown'
}

/** The service could not be reached: worth starting the row again by itself. */
function isNetworkFailure(error: unknown): boolean {
  const reason = reasonOf(error)
  return reason === 'network' || reason === 'privateDns'
}

/** Films and series only: the picture check, the picture fix and the language step mean nothing for songs and books. */
const isVideo = (media: MediaKind): boolean => media === 'movie' || media === 'tv'

/** Where a grab came from, for the log: the indexer site of a torrent, else the service. */
function releaseSite(json: string | null): string {
  if (!json) return 'no release'
  try {
    const release = JSON.parse(json) as ChosenRelease
    if (release.source === 'torrent') return `site ${release.site}`
    return release.source === 'zlibrary' ? 'Z-Library' : 'YouTube Music'
  } catch {
    return 'unreadable release'
  }
}

/** A copy as the log names it: `"Name" from Site`, or `"Title" (YouTube Music)`. */
const copyName = (r: ChosenRelease): string =>
  r.source === 'torrent' ? `"${r.rawName}" from ${r.site}` : `"${r.title}" (${r.source === 'zlibrary' ? 'Z-Library' : 'YouTube Music'})`

/** Deepest folder that holds every given folder (they share a media folder, so never above it in practice). */
export function commonFolder(first: string, others: string[], pathApi: PlatformPath = nodePath): string {
  const firstParts = first.split(pathApi.sep)
  let length = firstParts.length
  for (const other of others) {
    const parts = other.split(pathApi.sep)
    let i = 0
    while (i < length && i < parts.length && parts[i] === firstParts[i]) i++
    length = i
  }
  const common = firstParts.slice(0, length).join(pathApi.sep)
  // Nothing shared but the root: "" on POSIX, and a bare "C:" (the current folder of drive C) on Windows.
  const root = pathApi.parse(first).root
  return common === '' || common === root.replace(/[\\/]+$/, '') ? root : common
}

export function createDownloadsService(deps: ServiceDeps, methodList: DownloadMethod[], options: DownloadsOptions = {}): DownloadsQueue {
  const { db, events, paths, settings } = deps
  const concurrency = Math.max(1, options.concurrency ?? 2)
  const naming = options.naming ?? defaultNaming
  const mover = options.mover ?? createFileMover(db)
  const parse = options.parse ?? parseTitle
  const audio = options.audio
  const methods = new Map(methodList.map((m) => [m.kind, m]))
  const networkRetryMs = options.networkRetryMs ?? NETWORK_RETRY_MS
  const keeper = options.tracks
    ? createTrackKeeper({
        ...options.tracks,
        db,
        settings,
        binDir: paths.bin,
        changed: (id) => emitNow(id),
        libraryProgress: (progress) => events.emit('tracks.libraryProgress', progress)
      })
    : null
  // Always on: films and episodes are checked for broken timestamps whether or not the language step is offered.
  const fixer = createPictureFixer({
    db,
    run: options.tracks?.run ?? runProcess,
    ffmpeg: options.tracks?.ffmpeg ?? (() => locateFfmpeg(paths.bin)),
    sharing: options.tracks?.sharing
  })

  const runs = new Map<number, Run>()
  const throttles = new Map<number, Throttle>()
  const cancelling = new Set<number>()
  /** Rows the service asked us to leave alone for a while: waiting, but not started until the timer fires. */
  const holds = new Map<number, NodeJS.Timeout>()
  /** Destinations promised to a move in progress, so two parallel rows never pick the same name. */
  const reserved = new Set<string>()
  /** Share of the picture fix done, by row, while a row shows Fixing the picture. */
  const fixing = new Map<number, number>()
  /** Rows switching to another copy on the person's answer: a second click does nothing. */
  const answering = new Set<number>()
  /** Epoch ms when the daily limit of a row that hit it ends; unknown (absent) after a restart, when trying again tells. */
  const limitEnds = new Map<number, number>()
  let started = false
  let starting = false
  let recovery: Promise<void> = Promise.resolve()

  // ── data access ───────────────────────────────────────────────────────────
  const getDownload = (id: number) =>
    db.prepare('SELECT * FROM downloads WHERE id = ? AND cleared = 0').get(id) as unknown as DownloadRecord | undefined
  const getItems = (id: number, states?: ItemState[]) => {
    const all = db.prepare('SELECT * FROM download_items WHERE download_id = ? ORDER BY id').all(id) as unknown as ItemRecord[]
    return states ? all.filter((i) => states.includes(i.state)) : all
  }
  const setItem = (id: number, fields: Partial<Pick<ItemRecord, 'state' | 'source_path' | 'dest_path'>>) => {
    const keys = Object.keys(fields) as (keyof typeof fields)[]
    db.prepare(`UPDATE download_items SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...keys.map((k) => fields[k] ?? null), id)
  }
  const nextPosition = () => {
    const row = db.prepare('SELECT COALESCE(MAX(position), 0) + 1 AS p FROM downloads').get()
    return Number(row?.p)
  }

  const itemRefs = (id: number): DownloadItemRef[] =>
    getItems(id).flatMap((i): DownloadItemRef[] => {
      if (i.item_kind === 'movie' && i.tmdb_id !== null) return [{ kind: 'movie', tmdbId: i.tmdb_id }]
      if (i.item_kind === 'episode' && i.tmdb_id !== null && i.season !== null && i.episode !== null)
        return [{ kind: 'episode', tmdbId: i.tmdb_id, season: i.season, episode: i.episode }]
      if (i.item_kind === 'song' && i.recording_id !== null) return [{ kind: 'song', recordingId: i.recording_id }]
      // The files of one audiobook are one book.
      if (i.item_kind === 'book' && i.book_id !== null) return (namedItem(i).naming.part ?? 1) > 1 ? [] : [{ kind: 'book', bookId: i.book_id, volume: i.volume }]
      return []
    })

  const toRow = (r: DownloadRecord): DownloadRow => {
    const step = r.state === 'done' && keeper ? keeper.extraOf(r) : null
    // Films and series: fetching the files fills the bar to 90 %, their language step the rest (SPEC › Downloads tab).
    const progress =
      r.state === 'downloading' && r.stage === 'fixing'
        ? FILES_SHARE + (1 - FILES_SHARE) * (fixing.get(r.id) ?? 0)
        : !keeper || !isVideo(r.media)
          ? r.progress
          : r.state !== 'done'
            ? r.progress * FILES_SHARE
            : step === null
              ? 1
              : FILES_SHARE + (1 - FILES_SHARE) * (step.state === 'working' ? step.progress : 0)
    return {
      id: r.id,
      title: r.title,
      media: r.media,
      artwork: r.artwork,
      state: r.state,
      progress,
      // A stage is shown while the row works, and for the "the service asked to wait" hold; never on a paused or queued row.
      stage: r.state === 'downloading' || (r.state === 'waiting' && r.stage === 'busyLater') ? r.stage : null,
      speed: r.state === 'downloading' ? (runs.get(r.id)?.live?.speed ?? null) : null,
      eta: r.state === 'downloading' ? (runs.get(r.id)?.live?.eta ?? null) : null,
      giveUpAt: r.state === 'downloading' ? (runs.get(r.id)?.live?.giveUpAt ?? null) : null,
      // A hand-picked copy moves on only once the person chose to switch (SPEC › Interactive).
      nextCopy: r.fallbacks !== null && (!r.hand_picked || r.timing_answer === 'switch') && (JSON.parse(r.fallbacks) as unknown[]).length > 0,
      target: JSON.parse(r.asked ?? r.target) as GrabTarget,
      items: itemRefs(r.id),
      service: r.service,
      // On a row that did not fail it only says the VPN is still to be checked (see fetchRemaining).
      failure: r.state === 'failed' ? r.failure : null,
      destPath: r.dest_path,
      createdAt: r.created_at,
      finishedAt: r.finished_at,
      extraLanguages: step,
      languages: r.languages === null ? null : (JSON.parse(r.languages) as LanguageRequest),
      brokenCopy: r.timing_state === 'ask',
      // Off as soon as it is answered: moving to another copy takes a moment.
      loginAsked: r.login_asked === 1 && !answering.has(r.id),
      pictureFix: r.timing_state === 'fixFailed' ? 'failed' : null
    }
  }

  // ── progress and events ───────────────────────────────────────────────────
  const throttleOf = (id: number): Throttle => {
    let t = throttles.get(id)
    if (!t) {
      t = { lastAt: 0, emittedProgress: -1, emittedStage: undefined, emittedGiveUpAt: undefined, emittedAt: 0, timer: undefined }
      throttles.set(id, t)
    }
    return t
  }

  /** Writes the latest method report (progress, stage, resume state) to the row. */
  const flushLive = (id: number) => {
    const run = runs.get(id)
    if (!run?.dirty || !run.live) return
    const { progress, stage, methodState } = run.live
    run.dirty = false
    db.prepare(
      'UPDATE downloads SET progress = ?, stage = ?, method_state = COALESCE(?, method_state), updated_at = ? WHERE id = ?'
    ).run(progress, stage, methodState === undefined ? null : JSON.stringify(methodState), new Date().toISOString(), id)
  }

  /** Sends the row to the renderer now (state changes always do), and remembers what was sent. */
  const emitNow = (id: number) => {
    const t = throttleOf(id)
    clearTimeout(t.timer)
    t.timer = undefined
    flushLive(id)
    const record = getDownload(id)
    if (!record) return
    t.lastAt = Date.now()
    t.emittedProgress = record.progress
    t.emittedStage = record.stage
    t.emittedGiveUpAt = runs.get(id)?.live?.giveUpAt
    t.emittedAt = Date.now()
    events.emit('downloads.updated', toRow(record))
  }

  /** The row moves on to a new stage (converting, moving): written and sent at once, and kept over the last method report. */
  const setStage = (id: number, stage: DownloadStage) => {
    const run = runs.get(id)
    if (run?.live) run.live = { ...run.live, stage, speed: undefined, eta: undefined, giveUpAt: undefined }
    db.prepare('UPDATE downloads SET stage = ? WHERE id = ? AND cleared = 0').run(stage, id)
    emitNow(id)
  }

  /** At most one write per EMIT_EVERY_MS; an event for a 1 % step, a new stage, a new give-up time, or fresher speed numbers. */
  const publish = (id: number) => {
    const t = throttleOf(id)
    t.timer = undefined
    t.lastAt = Date.now()
    flushLive(id)
    const record = getDownload(id)
    if (!record) return
    const live = runs.get(id)?.live
    const speedStale = live?.speed !== undefined && t.lastAt - t.emittedAt >= REFRESH_SPEED_MS
    if (
      Math.abs(record.progress - t.emittedProgress) < PROGRESS_STEP &&
      record.stage === t.emittedStage &&
      live?.giveUpAt === t.emittedGiveUpAt &&
      !speedStale
    )
      return
    t.emittedProgress = record.progress
    t.emittedStage = record.stage
    t.emittedGiveUpAt = live?.giveUpAt
    t.emittedAt = t.lastAt
    events.emit('downloads.updated', toRow(record))
  }

  const onReport = (id: number, run: Run, report: MethodProgress) => {
    if (runs.get(id) !== run || !Number.isFinite(report.progress)) return
    run.live = {
      progress: Math.min(1, Math.max(0, report.progress)),
      stage: report.stage,
      speed: report.speed,
      eta: report.eta,
      giveUpAt: report.giveUpAt,
      methodState: report.methodState ?? run.live?.methodState
    }
    run.dirty = true
    const t = throttleOf(id)
    if (t.timer) return
    const wait = t.lastAt + EMIT_EVERY_MS - Date.now()
    if (wait <= 0) publish(id)
    else {
      t.timer = setTimeout(() => publish(id), wait)
      t.timer.unref?.()
    }
  }

  const forget = (id: number) => {
    const t = throttles.get(id)
    clearTimeout(t?.timer)
    throttles.delete(id)
    limitEnds.delete(id)
  }

  const release = (id: number) => {
    clearTimeout(holds.get(id))
    holds.delete(id)
  }

  /** The service said "try later": show the row as Waiting and start it again after `delayMs`. */
  const holdForRetry = (id: number, delayMs: number) => {
    release(id)
    db.prepare("UPDATE downloads SET state = 'waiting', stage = 'busyLater', failure = NULL, login_asked = 0, updated_at = ? WHERE id = ? AND cleared = 0").run(
      new Date().toISOString(),
      id
    )
    const timer = setTimeout(() => {
      holds.delete(id)
      schedule()
    }, delayMs)
    timer.unref()
    holds.set(id, timer)
    emitNow(id)
  }

  // ── jobs ──────────────────────────────────────────────────────────────────
  const workDirOf = (id: number) => join(paths.userData, 'staging', String(id))

  const releaseOf = (record: DownloadRecord): ChosenRelease => {
    if (!record.release) throw new MethodFailure('noSource', 'The download has no release to fetch')
    return JSON.parse(record.release) as ChosenRelease
  }

  const buildJob = (record: DownloadRecord, items: ItemRecord[]): DownloadJob => ({
    downloadId: record.id,
    title: record.title,
    media: record.media,
    target: JSON.parse(record.target) as GrabTarget,
    release: releaseOf(record),
    items: items.map((i) => {
      const { album, bookKind, bookTitles, authors, audio, part } = namedItem(i).naming
      return {
        itemId: i.id,
        kind: i.item_kind,
        title: i.title,
        season: i.season,
        episode: i.episode,
        fileIndex: i.file_index,
        album: i.item_kind === 'song' ? (album ?? null) : null,
        book:
          i.item_kind === 'book'
            ? { kind: bookKind ?? 'book', volume: i.volume, titles: bookTitles ?? [], authors: authors ?? [], ...(audio ? { audio } : {}), ...(part === undefined ? {} : { part }) }
            : undefined
      }
    }),
    methodState: record.method_state === null ? null : JSON.parse(record.method_state),
    workDir: workDirOf(record.id)
  })

  // ── placing finished files ────────────────────────────────────────────────
  /** First free name: the planned one, then "name (2).ext", "name (3).ext" … */
  const reserveDestination = async (planned: string): Promise<string> => {
    const { dir, name, ext } = parsePath(planned)
    for (let n = 1; ; n++) {
      const candidate = n === 1 ? planned : join(dir, `${name} (${n})${ext}`)
      // Check the disk first, then claim in the same tick: no other row can slip in between.
      if (!(await exists(candidate)) && !reserved.has(candidate)) {
        reserved.add(candidate)
        return candidate
      }
    }
  }

  const namedItem = (item: ItemRecord): NamedItem => ({
    kind: item.item_kind,
    title: item.title,
    tmdbId: item.tmdb_id,
    season: item.season,
    episode: item.episode,
    volume: item.volume,
    naming: item.naming ? (JSON.parse(item.naming) as ItemNaming) : {}
  })

  /** The item is whole at its destination: mark it done and remember it (the Downloaded flag). */
  const finishItem = (record: DownloadRecord, item: ItemRecord, destination: string) => {
    const release = releaseOf(record)
    transaction(db, () => {
      setItem(item.id, { state: 'done', dest_path: destination })
      db.prepare('UPDATE download_items SET progress = 1 WHERE id = ?').run(item.id)
      db.prepare(
        `INSERT INTO history (item_kind, tmdb_id, season, episode, recording_id, album_id, book_id, volume, title, release_name, site, infohash,
                              method, dest_path, download_id, downloaded_at, audio)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      ).run(
        item.item_kind,
        item.tmdb_id,
        item.season,
        item.episode,
        item.recording_id,
        item.album_id,
        item.book_id,
        item.volume,
        item.title,
        release.source === 'torrent' ? release.rawName : null,
        release.source === 'torrent' ? release.site : null,
        release.source === 'torrent' ? release.infohash : null,
        record.method,
        destination,
        record.id,
        new Date().toISOString(),
        namedItem(item).naming.audio ? 1 : 0
      )
    })
  }

  /**
   * Torrent and debrid music is converted (lossless) and tagged before it is placed. Returns whether
   * the file was left untouched, so a torrent file in the hidden folder can then move into the music
   * folder and seed from there instead of being copied.
   */
  const finishAudio = async (record: DownloadRecord, item: ItemRecord, source: string, signal: AbortSignal): Promise<{ source: string; untouched: boolean }> => {
    if (!audio || record.media !== 'music' || item.item_kind !== 'song' || record.method === 'ytmusic') return { source, untouched: false }
    if (!(await exists(source))) return { source, untouched: false } // already moved: the mover finishes the job
    const named = namedItem(item).naming
    setStage(record.id, 'preparing')
    const finished = await audio.finish({
      itemId: item.id,
      source,
      tags: {
        title: item.title,
        artist: named.artist ?? '',
        album: named.album ?? '',
        track: named.trackNumber ?? null,
        trackTotal: null,
        disc: null,
        discTotal: null,
        year: named.year ? String(named.year) : null
      },
      albumId: item.album_id,
      workDir: workDirOf(record.id),
      keepOriginal: isInside(paths.seeding, source),
      allowLossless: musicLosslessAllowed(settings.get().quality.music),
      signal
    })
    if (finished.path !== source) setItem(item.id, { source_path: finished.path })
    return { source: finished.path, untouched: finished.action === 'keep' }
  }

  const placeItem = async (record: DownloadRecord, item: ItemRecord, signal: AbortSignal): Promise<void> => {
    if (!item.source_path) throw new MethodFailure('notFoundOnDisk', `No fetched file for "${item.title}"`)
    // A crash after the move but before the bookkeeping: the file is already where it was going.
    if (item.state === 'moving' && item.dest_path && (await exists(item.dest_path))) {
      finishItem(record, item, item.dest_path)
      return
    }
    const { source, untouched } = await finishAudio(record, item, item.source_path, signal)
    const planned =
      item.state === 'fetched' || !item.dest_path
        ? mover.destination(settings.get().folders, record.media, relativeName(naming, namedItem(item), releaseOf(record), source, parse))
        : item.dest_path
    const destination = await reserveDestination(planned)
    try {
      setItem(item.id, { state: 'moving', dest_path: destination })
      setStage(record.id, 'moving')
      // A file kept for seeding is copied (the original keeps seeding), unless nothing was changed in it:
      // then it moves and seeds from the music folder.
      await mover.place(source, destination, isInside(paths.seeding, source) && !untouched, item.id)
    } catch (error) {
      // A vanished source cannot be moved again: fetch it afresh. Anything else is retried as a move.
      const gone = errnoCode(error) === 'ENOENT'
      setItem(item.id, { state: gone ? 'failed' : 'fetched', source_path: gone ? null : source })
      throw error
    } finally {
      reserved.delete(destination)
    }
    finishItem(record, item, destination)
  }

  /** Places every fetched item, in order. Returns false when a cancel stopped it. */
  const placeReady = async (id: number, run: Run): Promise<boolean> => {
    for (const item of getItems(id, ['fetched', 'moving'])) {
      if (run.stop === 'cancel') return false
      const record = getDownload(id)
      if (!record) return false
      await placeItem(record, item, run.controller.signal)
    }
    return true
  }

  const callAfterPlaced = async (record: DownloadRecord) => {
    const method = methods.get(record.method)
    if (!method?.afterPlaced) return
    const items = getItems(record.id)
    const placed: PlacedFile[] = []
    for (const i of items) {
      if (i.state !== 'done' || !i.source_path || !i.dest_path) continue
      // Kept = the original is still where it was (copied, not moved): it keeps seeding from the hidden folder.
      placed.push({ itemId: i.id, from: i.source_path, to: i.dest_path, kept: isInside(paths.seeding, i.source_path) && (await exists(i.source_path)) })
    }
    try {
      await method.afterPlaced(buildJob(record, items), placed)
    } catch (error) {
      console.error(`[downloads] ${record.method} afterPlaced failed for #${record.id}`, error)
    }
  }

  const complete = async (id: number): Promise<void> => {
    const record = getDownload(id)
    if (!record) return
    const items = getItems(id)
    if (items.some((i) => i.state !== 'done' && i.state !== 'skipped'))
      throw new MethodFailure('unknown', `Download #${id} finished with items still open`)
    await callAfterPlaced(record)
    await rm(workDirOf(id), { recursive: true, force: true })
    // After afterPlaced, so a torrent knows it seeds the placed file and stops before the fix replaces it.
    if (isVideo(record.media)) {
      let emittedAt = 0
      try {
        await fixer.fixPlaced(id, {
          signal: runs.get(id)?.controller.signal,
          fixing: () => {
            fixing.set(id, 0)
            setStage(id, 'fixing')
          },
          report: (done) => {
            fixing.set(id, done)
            if (Date.now() - emittedAt < EMIT_EVERY_MS) return
            emittedAt = Date.now()
            emitNow(id)
          }
        })
      } finally {
        fixing.delete(id)
      }
    }
    const [firstFolder, ...otherFolders] = items.flatMap((i) => (i.dest_path ? [dirname(i.dest_path)] : []))
    const now = new Date().toISOString()
    const run = runs.get(id)
    if (run) run.dirty = false
    db.prepare(
      `UPDATE downloads SET state = 'done', progress = 1, stage = NULL, failure = NULL, dest_path = ?, finished_at = ?, updated_at = ?
       WHERE id = ?`
    ).run(firstFolder === undefined ? null : commonFolder(firstFolder, otherFolders), now, now, id)
    // The language step opens before the row is sent, so a film or episode never shows Complete while it is still open.
    if (isVideo(record.media) && keeper) void keeper.check(id)
    emitNow(id)
  }

  /**
   * The head of the copy's first video file arrived (DownloadJob.checkHead): a copy with broken timestamps is
   * dropped for the next one, asked about when the person picked it, or kept to be fixed when it is the last.
   */
  const checkCopy = async (id: number, path: string, signal: AbortSignal): Promise<void> => {
    const health = await fixer.health(path, signal)
    const record = getDownload(id)
    if (!record) return
    if (health?.damaged) {
      const gaps = `${health.collapsedGaps} of ${health.gaps} gaps collapsed`
      if (record.fallbacks !== null && (!record.hand_picked || record.timing_answer === 'switch')) throw new MethodFailure('brokenTimestamps', gaps)
      if (record.fallbacks !== null) throw new CopyQuestion(gaps)
      console.warn(`[downloads] #${id} ${copyName(releaseOf(record))} has broken video timestamps (${gaps}) and no other copy is left; downloading it to fix its picture`)
    }
    // Fine, kept, or not readable here: the files are checked again once placed.
    if (!health?.damaged) console.info(`[downloads] #${id} ${copyName(releaseOf(record))}: ${health ? `video timestamps fine (${health.collapsedGaps} of ${health.gaps} gaps collapsed)` : 'video timestamps not readable from its head'}`)
    db.prepare("UPDATE downloads SET timing_state = 'checked' WHERE id = ?").run(id)
  }

  /** An audiobook came as several files: its row becomes one row per file, numbered in listening order. */
  const splitItem = (item: ItemRecord, files: readonly string[]): void => {
    const { naming } = namedItem(item)
    const numbered = (n: number): string => JSON.stringify({ ...naming, part: n, parts: files.length })
    transaction(db, () => {
      setItem(item.id, { state: 'fetched', source_path: files[0]! })
      db.prepare('UPDATE download_items SET naming = ? WHERE id = ?').run(numbered(1), item.id)
      const insert = db.prepare(
        "INSERT INTO download_items (download_id, item_kind, book_id, volume, title, state, source_path, naming) VALUES (?, ?, ?, ?, ?, 'fetched', ?, ?)"
      )
      for (const [i, file] of files.entries()) if (i > 0) insert.run(item.download_id, item.item_kind, item.book_id, item.volume, item.title, file, numbered(i + 1))
    })
  }

  // ── running a row ─────────────────────────────────────────────────────────
  const fetchRemaining = async (id: number, run: Run): Promise<boolean> => {
    const record = getDownload(id)
    const remaining = getItems(id, ['pending', 'fetching', 'failed'])
    if (!record || remaining.length === 0) return true
    const method = methods.get(record.method)
    if (!method) throw new MethodFailure('unknown', `No way to download with ${record.method}`)
    // The row came to a direct torrent from another method (see switchCopy) and the VPN was not checked since. The mark
    // stays on the row until the check passes, so a pause, a retry or a restart cannot skip it.
    if (record.failure === 'fallbackNeedsVpn' && record.method === 'torrent') {
      const warns = await options.vpnWarns?.().catch((error: unknown) => (console.error('[downloads] checking the VPN failed', error), true))
      if (run.stop) return false
      if (warns) throw new MethodFailure('fallbackNeedsVpn', 'The next copy is a direct torrent and no VPN is on')
      db.prepare('UPDATE downloads SET failure = NULL WHERE id = ?').run(id)
    }
    for (const item of remaining) setItem(item.id, { state: 'fetching' })
    await mkdir(workDirOf(id), { recursive: true })

    // A copy is peeked at once, before any of its files arrived; a kept copy is not asked about again.
    const peek = isVideo(record.media) && record.timing_state !== 'checked' && record.timing_answer !== 'keep' && getItems(id, ['fetched', 'moving', 'done']).length === 0
    const job: DownloadJob = { ...buildJob(record, remaining), checkHead: peek ? (path, signal) => checkCopy(id, path, signal) : undefined }
    const fetched: FetchedFile[] = await method.fetch(job, (p) => onReport(id, run, p), run.controller.signal)
    if (run.stop === 'cancel') return false

    const byItem = new Map<number, string[]>()
    for (const { itemId, path } of fetched) byItem.set(itemId, [...(byItem.get(itemId) ?? []), path])
    let missing: ItemRecord | undefined
    for (const item of remaining) {
      const all = byItem.get(item.id) ?? []
      const { part } = namedItem(item).naming
      // Already split: this row wants its own file again, not the whole audiobook.
      const files = part !== undefined && all.length > 1 ? all.slice(part - 1, part) : all
      const there = files.length > 0 && (await Promise.all(files.map((file) => exists(file)))).every(Boolean)
      if (!there) {
        setItem(item.id, { state: 'failed' })
        missing ??= item
      } else if (files.length > 1) splitItem(item, files)
      else setItem(item.id, { state: 'fetched', source_path: files[0]! })
    }
    if (missing) throw new MethodFailure('notFoundOnDisk', `The download did not leave a file for "${missing.title}"`)
    db.prepare('UPDATE downloads SET progress = 1 WHERE id = ?').run(id)
    if (run.live) run.live = { ...run.live, progress: 1 }
    return true
  }

  const processRow = async (id: number, run: Run): Promise<void> => {
    if (!(await placeReady(id, run))) return
    if (run.movesOnly) {
      if (getItems(id, ['pending', 'fetching', 'failed']).length === 0) await complete(id)
      return
    }
    if (!(await fetchRemaining(id, run))) return
    if (!(await placeReady(id, run))) return
    await complete(id)
  }

  /**
   * Auto's copy has no source (no sharers, its site or the service refused it, no file for an episode) or broken
   * timestamps, and none of its files arrived: drop it and start the row again on the next copy Auto would take, so
   * the person sees one download that worked rather than a failure. A Z-Library copy is dropped for any failure of
   * its own, but not for this computer's (disk full), which would burn through every copy; when the site itself stays
   * out of reach, the row goes to its first copy from elsewhere. A hand-picked copy only once the person chose
   * "Use another copy". False when no copy is left (the row then fails).
   */
  const tryNextCopy = async (id: number, run: Run, error: unknown): Promise<boolean> => {
    if (!(error instanceof MethodFailure)) return false
    const record = getDownload(id)
    const ofThisCopy =
      record?.method === 'zlibrary'
        ? error.code !== 'privateDns' && error.code !== 'diskFull'
        : error.code === 'noSource' || error.code === 'brokenTimestamps'
    if (!ofThisCopy) return false
    if (!record?.fallbacks || (record.hand_picked && record.timing_answer !== 'switch')) return false
    // Songs placed from another route (YouTube Music before its fallback) stay; files of this copy that were placed
    // and still seed do not survive dropping it, so a copy that delivered any of its own files is kept.
    const placed = getItems(id, ['fetched', 'moving', 'done'])
    if (placed.some((i) => i.state !== 'done' || record.media !== 'music' || (i.source_path !== null && isInside(paths.seeding, i.source_path)))) return false
    const reason = error.code === 'brokenTimestamps' ? 'has broken video timestamps' : error.code === 'noSource' ? 'has no source' : `failed with ${error.code}`
    const copies = JSON.parse(record.fallbacks) as ChosenRelease[]
    // The site's other copies are as far out of reach as this one.
    const reachable = record.method === 'zlibrary' && error.code === 'network' ? copies.filter((c) => c.source !== 'zlibrary') : copies
    return switchCopy(id, record, `${reason} (${error.message})`, run, reachable)
  }

  /** How a copy is fetched: its own service, or for a torrent the way the row already goes, else the one in Settings. */
  const methodFor = (copy: ChosenRelease, record: DownloadRecord): Pick<DownloadRecord, 'method' | 'service'> => {
    if (copy.source === 'zlibrary') return { method: 'zlibrary', service: null }
    if (copy.source === 'youtubeMusic') return { method: 'ytmusic', service: null }
    if (record.method === 'torrent' || record.method === 'debrid') return { method: record.method, service: record.service }
    const { downloadMethod, debrid } = settings.get()
    return { method: downloadMethod, service: downloadMethod === 'debrid' ? debrid.service : null }
  }

  /**
   * Drops the row's copy and its partial data, and puts the row on the first of `copies` (default: its next copies),
   * on the method that fetches it; a paused row stays paused.
   */
  const switchCopy = async (
    id: number,
    record: DownloadRecord,
    reason: string,
    run?: Run,
    copies = JSON.parse(record.fallbacks ?? '[]') as ChosenRelease[]
  ): Promise<boolean> => {
    const [next, ...rest] = copies
    if (!next) return false
    const { method, service } = methodFor(next, record)
    try {
      await methods.get(record.method)?.discard(buildJob(record, getItems(id)))
    } catch (discardError) {
      console.error(`[downloads] discarding the failed copy of #${id} failed`, discardError)
    }
    await rm(workDirOf(id), { recursive: true, force: true })
    console.warn(`[downloads] #${id} ${copyName(releaseOf(record))} ${reason}; trying the next copy, ${copyName(next)}`)
    // The failed copy's live progress and saved state must not be written back over the fresh start.
    if (run) {
      run.live = null
      run.dirty = false
    }
    transaction(db, () => {
      // The next copy of an audiobook may be cut into other files: it starts again as one.
      db.prepare("DELETE FROM download_items WHERE download_id = ? AND json_extract(naming, '$.part') > 1").run(id)
      db.prepare("UPDATE download_items SET naming = json_remove(naming, '$.part', '$.parts') WHERE download_id = ? AND json_extract(naming, '$.part') = 1").run(id)
      // A file index belongs to the torrent it was read from.
      db.prepare("UPDATE download_items SET state = 'pending', file_index = NULL, source_path = NULL WHERE download_id = ? AND state IN ('pending', 'fetching', 'failed')").run(id)
      db.prepare(
        // A row paused meanwhile stays paused, on its next copy. The next copy is checked afresh.
        "UPDATE downloads SET method = ?, service = ?, release = ?, fallbacks = ?, method_state = NULL, state = CASE WHEN state = 'paused' THEN state ELSE 'waiting' END, stage = NULL, progress = 0, failure = ?, timing_state = NULL, login_asked = 0, updated_at = ? WHERE id = ? AND cleared = 0"
      ).run(
        method,
        service,
        JSON.stringify(next),
        rest.length > 0 ? JSON.stringify(rest) : null,
        // Nobody agreed to a direct torrent for this row: marked, so the VPN is checked before it starts.
        method === 'torrent' && record.method !== 'torrent' ? 'fallbackNeedsVpn' : null,
        new Date().toISOString(),
        id
      )
    })
    emitNow(id)
    return true
  }

  /** Runs a switch the person asked for on a paused row, then lets the row go on. */
  const switchOnAnswer = async (id: number, move: () => Promise<unknown>): Promise<void> => {
    // The row stays paused while its copy is dropped, so nothing starts the old copy meanwhile.
    answering.add(id)
    try {
      await move()
      db.prepare("UPDATE downloads SET state = 'waiting', updated_at = ? WHERE id = ? AND state = 'paused' AND timing_state IS NULL AND login_asked = 0 AND cleared = 0").run(
        new Date().toISOString(),
        id
      )
    } catch (error) {
      console.error(`[downloads] moving #${id} to its next copy failed`, error)
    } finally {
      answering.delete(id)
      emitNow(id)
      schedule()
    }
  }

  /** The daily-limit question is asked once per copy, across restarts too: the answer is kept with the copy. */
  const markLoginAnswered = (id: number, record: DownloadRecord) =>
    db.prepare('UPDATE downloads SET release = ? WHERE id = ?').run(JSON.stringify({ ...releaseOf(record), loginAnswered: true }), id)

  /**
   * No login for today's limit: the row takes its best copy from elsewhere. Every Z-Library copy hits the same limit,
   * so they go last, this one first among them, for when the others come to nothing. With no other copy, or on a
   * hand-picked one nobody chose to leave, the row waits for the limit to end.
   */
  const passLimit = async (id: number, run?: Run): Promise<void> => {
    const record = getDownload(id)
    if (!record) return
    const copies = JSON.parse(record.fallbacks ?? '[]') as ChosenRelease[]
    const others = copies.filter((c) => c.source !== 'zlibrary')
    if (others.length > 0 && (!record.hand_picked || record.timing_answer === 'switch')) {
      await switchCopy(id, record, 'is over the daily limit', run, [...others, releaseOf(record), ...copies.filter((c) => c.source === 'zlibrary')])
      return
    }
    holdForRetry(id, Math.max(0, (limitEnds.get(id) ?? 0) - Date.now()))
  }

  /** Not now / Don't ask again: this copy is not asked about again, and a hand-picked row moves on by itself from now on. */
  const declineLogin = (id: number, record: DownloadRecord) => {
    markLoginAnswered(id, record)
    if (record.hand_picked) db.prepare("UPDATE downloads SET timing_answer = 'switch' WHERE id = ?").run(id)
  }

  /** Z-Library gives no more books today: ask for a login when that can help and was not asked for this copy, else go on without. */
  const onDailyLimit = async (id: number, run: Run, limit: DailyLimit): Promise<void> => {
    flushLive(id)
    limitEnds.set(id, Date.now() + limit.retryAfterMs)
    const record = getDownload(id)
    if (!record) return
    const copy = releaseOf(record)
    const open = !limit.loggedIn && !(copy.source === 'zlibrary' && copy.loginAnswered)
    if (open && run.loginAnswer === 'loggedIn') {
      markLoginAnswered(id, record)
      db.prepare("UPDATE downloads SET state = 'waiting', stage = NULL, updated_at = ? WHERE id = ? AND cleared = 0").run(new Date().toISOString(), id)
      emitNow(id)
      return
    }
    if (open && run.loginAnswer === null && settings.get().books.askZlibraryLogin) {
      console.warn(`[downloads] #${id} ${copyName(copy)} is over the daily limit; asking for a login`)
      db.prepare("UPDATE downloads SET state = 'paused', stage = NULL, login_asked = 1, updated_at = ? WHERE id = ? AND cleared = 0").run(new Date().toISOString(), id)
      emitNow(id)
      return
    }
    if (open && run.loginAnswer !== null) declineLogin(id, record)
    await passLimit(id, run)
  }

  /**
   * A YouTube Music row failed, whatever the reason (age or bot check, refusal, rate limit, no match, a yt-dlp
   * error): the songs it delivered are kept and placed, and the rest comes from the copy the torrent fallback
   * finds, on the user's download method, in the same row (SPEC "Music — when YouTube Music fails": any
   * issue on YouTube falls back to torrents, never fails). With no copy the row fails in
   * plain words. Always settles the row (true), unless it is not a YouTube Music row with a fallback to ask.
   */
  const fallFromYouTube = async (id: number, run: Run, error: unknown): Promise<boolean> => {
    const find = options.musicFallback
    if (!find || getDownload(id)?.method !== 'ytmusic') return false
    // The latest saved state says which songs are complete.
    flushLive(id)
    run.live = null
    run.dirty = false
    const record = getDownload(id)
    if (!record) return true
    const method = methods.get(record.method)
    const total = getItems(id).length
    const open = getItems(id, ['pending', 'fetching', 'failed'])
    let finished: FetchedFile[] = []
    try {
      finished = (await method?.finished?.(buildJob(record, open))) ?? []
    } catch (keepError) {
      console.error(`[downloads] reading the songs #${id} already has failed`, keepError)
    }
    const byItem = new Map(finished.map((f) => [f.itemId, f.path]))
    for (const item of open) {
      const path = byItem.get(item.id)
      if (path) setItem(item.id, { state: 'fetched', source_path: path })
    }
    try {
      if (!(await placeReady(id, run))) return true
    } catch (placeError) {
      fail(id, placeError)
      return true
    }
    const left = getItems(id, ['pending', 'fetching', 'failed'])
    const kept = `kept ${total - left.length} of ${total}`
    if (left.length === 0) {
      console.warn(`[downloads] #${id} YouTube Music failed (${describeError(error)}) after its last song arrived; ${kept}`)
      await complete(id)
      return true
    }
    try {
      await method?.discard(buildJob(record, left))
    } catch (discardError) {
      console.error(`[downloads] discarding the YouTube Music leftovers of #${id} failed`, discardError)
    }
    await rm(workDirOf(id), { recursive: true, force: true })
    db.prepare('UPDATE downloads SET method_state = NULL WHERE id = ?').run(id)
    if (run.stop) return true

    setStage(id, 'searching')
    let answer: MusicFallbackAnswer
    try {
      answer = await find({
        title: record.title,
        target: JSON.parse(record.target) as GrabTarget,
        recordingIds: left.flatMap((i) => (i.recording_id ? [i.recording_id] : []))
      })
    } catch (findError) {
      console.error(`[downloads] looking for another copy of #${id} failed`, findError)
      answer = { found: false, reason: 'noCopy' }
    }
    // Paused or cancelled while the sites answered: the row belongs to pause / cancel now.
    if (run.stop) return true
    if (!answer.found) {
      console.warn(`[downloads] #${id} YouTube Music failed (${describeError(error)}); ${kept}; no other copy (${answer.reason})`)
      fail(id, new MethodFailure(answer.reason === 'needsVpn' ? 'fallbackNeedsVpn' : 'noOtherCopy', `YouTube Music failed: ${describeError(error)}`))
      return true
    }
    console.warn(`[downloads] #${id} YouTube Music failed (${describeError(error)}); ${kept}; getting the rest from ${copyName(answer.release)} via ${answer.method}`)
    transaction(db, () => {
      db.prepare("UPDATE download_items SET state = 'pending', file_index = NULL, source_path = NULL WHERE download_id = ? AND state IN ('pending', 'fetching', 'failed')").run(id)
      db.prepare(
        "UPDATE downloads SET method = ?, release = ?, fallbacks = ?, service = ?, method_state = NULL, state = CASE WHEN state = 'paused' THEN state ELSE 'waiting' END, stage = NULL, progress = 0, failure = NULL, updated_at = ? WHERE id = ? AND cleared = 0"
      ).run(
        answer.method,
        JSON.stringify(answer.release),
        answer.fallbacks.length > 0 ? JSON.stringify(answer.fallbacks) : null,
        answer.method === 'debrid' ? settings.get().debrid.service : null,
        new Date().toISOString(),
        id
      )
    })
    emitNow(id)
    return true
  }

  const fail = (id: number, error: unknown) => {
    const code = failureOf(error)
    const now = new Date().toISOString()
    db.prepare("UPDATE downloads SET state = 'failed', failure = ?, stage = NULL, finished_at = ?, updated_at = ? WHERE id = ? AND cleared = 0").run(
      code,
      now,
      now,
      id
    )
    emitNow(id)
    const row = db.prepare('SELECT title, media, method, release FROM downloads WHERE id = ?').get(id) as
      | { title: string; media: string; method: string; release: string | null }
      | undefined
    console.warn(
      `[downloads] #${id} failed: ${code}; ${row ? `${row.media} "${row.title}" via ${row.method} from ${releaseSite(row.release)}` : 'row gone'}; cause: ${describeError(error)}`
    )
  }

  /** Runs the row; a network failure starts it again by itself (networkRetryMs) before it counts. */
  const runWithRetries = async (id: number, run: Run): Promise<void> => {
    for (let retry = 0; ; retry++) {
      try {
        return await processRow(id, run)
      } catch (error) {
        const wait = networkRetryMs[retry]
        if (run.stop || run.movesOnly || wait === undefined || !isNetworkFailure(error)) throw error
        if (error instanceof MethodFailure && error.retryAfterMs !== undefined) throw error
        console.warn(`[downloads] #${id} could not reach its service (${describeError(error)}); trying again in ${wait / 1000} s (${retry + 1}/${networkRetryMs.length})`)
        flushLive(id)
        await delay(wait, undefined, { signal: run.controller.signal })
      }
    }
  }

  const execute = async (id: number, run: Run): Promise<void> => {
    try {
      await runWithRetries(id, run)
    } catch (error) {
      if (run.stop) {
        // Paused or cancelled: whatever was thrown while winding down is not a failure.
      } else if (error instanceof CopyQuestion) {
        // A hand-picked copy is never dropped without the person: the row waits, paused, on the question, its partial data kept.
        flushLive(id)
        db.prepare("UPDATE downloads SET state = 'paused', stage = NULL, timing_state = 'ask', updated_at = ? WHERE id = ? AND cleared = 0").run(new Date().toISOString(), id)
        const record = getDownload(id)
        if (record) console.warn(`[downloads] #${id} ${copyName(releaseOf(record))} has broken video timestamps (${error.message}); asking whether to use another copy`)
        emitNow(id)
      } else if (error instanceof DailyLimit) {
        await onDailyLimit(id, run, error).catch((limitError: unknown) => fail(id, limitError))
      } else if (run.movesOnly) console.error(`[downloads] finishing moves of #${id} failed; it will be retried`, error)
      else if (error instanceof MethodFailure && error.retryAfterMs !== undefined) holdForRetry(id, error.retryAfterMs)
      else if (
        !(await fallFromYouTube(id, run, error).catch((fallError: unknown) => {
          console.error(`[downloads] falling back from YouTube Music for #${id} failed`, fallError)
          return false
        }))
      ) {
        if (!(await tryNextCopy(id, run, error).catch((switchError: unknown) => (console.error(`[downloads] moving #${id} to its next copy failed`, switchError), false)))) fail(id, error)
      }
    } finally {
      flushLive(id)
      if (runs.get(id) === run) runs.delete(id)
      schedule()
    }
  }

  const startRun = (id: number, movesOnly: boolean): Run => {
    const run: Run = { controller: new AbortController(), stop: null, movesOnly, live: null, dirty: false, loginAnswer: null, promise: Promise.resolve() }
    runs.set(id, run)
    if (!movesOnly) {
      limitEnds.delete(id)
      // `failure` still says the VPN is to be checked, if it is (see fetchRemaining).
      db.prepare(
        "UPDATE downloads SET state = 'downloading', stage = ?, failure = CASE WHEN failure = 'fallbackNeedsVpn' AND method = 'torrent' THEN failure END, finished_at = NULL, updated_at = ? WHERE id = ?"
      ).run(
        FIRST_STAGE,
        new Date().toISOString(),
        id
      )
      emitNow(id)
    }
    run.promise = execute(id, run)
    return run
  }

  function schedule(): void {
    if (!started) return
    const free = concurrency - runs.size
    if (free <= 0) return
    const waiting = db.prepare("SELECT id FROM downloads WHERE state = 'waiting' AND cleared = 0 ORDER BY position, id").all() as { id: number }[]
    for (const { id } of waiting.filter((w) => !runs.has(w.id) && !holds.has(w.id)).slice(0, free)) startRun(id, false)
  }

  // ── startup ───────────────────────────────────────────────────────────────
  const recover = async () => {
    try {
      await mover.resume()
    } catch (error) {
      console.error('[downloads] could not finish every pending move', error)
    }
    if (keeper) await keeper.recover().catch((error: unknown) => console.error('[downloads] could not reset unfinished language rewrites', error))
    await fixer.recover().catch((error: unknown) => console.error('[downloads] could not remove unfinished picture fixes', error))
    // Rows whose files were fetched but not yet placed: finish them even if the user paused them.
    const unfinished = db
      .prepare(
        `SELECT DISTINCT d.id FROM downloads d JOIN download_items i ON i.download_id = d.id
         WHERE d.cleared = 0 AND d.state IN ('waiting', 'paused') AND i.state IN ('fetched', 'moving') ORDER BY d.position, d.id`
      )
      .all() as { id: number }[]
    for (const { id } of unfinished) await startRun(id, true).promise
    started = true
    schedule()
  }

  // ── the service ───────────────────────────────────────────────────────────
  return {
    list() {
      for (const id of runs.keys()) flushLive(id)
      return (db.prepare('SELECT * FROM downloads WHERE cleared = 0 ORDER BY position, id').all() as unknown as DownloadRecord[]).map(toRow)
    },

    running: () => db.prepare("SELECT 1 FROM downloads WHERE state = 'downloading' OR tracks_state = 'working' LIMIT 1").get() !== undefined,

    enqueue(request: EnqueueRequest) {
      if (!methods.has(request.method)) throw new AppError('INVALID_REQUEST', `No way to download with ${request.method}`)
      if (request.items.length === 0) throw new AppError('INVALID_REQUEST', 'A download needs at least one file')
      request.items.forEach(assertNameable)
      const now = new Date().toISOString()
      const id = transaction(db, () => {
        const { lastInsertRowid } = db
          .prepare(
            `INSERT INTO downloads (title, media, target, asked, artwork, method, release, fallbacks, original_language, languages, state, position, service, hand_picked, created_at, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'waiting', ?, ?, ?, ?, ?)`
          )
          .run(
            request.title,
            request.media,
            JSON.stringify(request.target),
            request.asked === undefined ? null : JSON.stringify(request.asked),
            request.artwork ?? null,
            request.method,
            JSON.stringify(request.release),
            request.fallbacks?.length ? JSON.stringify(request.fallbacks) : null,
            request.originalLanguage ?? null,
            request.languages ? JSON.stringify(request.languages) : null,
            nextPosition(),
            request.method === 'debrid' ? settings.get().debrid.service : null,
            request.handPicked ? 1 : 0,
            now,
            now
          )
        const insertItem = db.prepare(
          `INSERT INTO download_items (download_id, item_kind, tmdb_id, season, episode, recording_id, album_id, book_id, volume, title, file_index, state, naming)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`
        )
        for (const item of request.items)
          insertItem.run(
            lastInsertRowid,
            item.kind,
            item.tmdbId ?? null,
            item.season ?? null,
            item.episode ?? null,
            item.recordingId ?? null,
            item.albumId ?? null,
            item.bookId ?? null,
            item.volume ?? null,
            item.title,
            item.fileIndex,
            JSON.stringify(pickNaming(item))
          )
        return Number(lastInsertRowid)
      })
      emitNow(id)
      schedule()
      return id
    },

    isQueued(target) {
      const rows = db.prepare(`SELECT target, asked FROM downloads WHERE cleared = 0 AND state IN ${LIVE_STATES}`).all() as {
        target: string
        asked: string | null
      }[]
      const key = targetKey(target)
      // Exact: a season is not "queued" because one of its episodes is.
      return rows.some((r) => targetKey(JSON.parse(r.target) as GrabTarget) === key || (r.asked !== null && targetKey(JSON.parse(r.asked) as GrabTarget) === key))
    },

    pause(id) {
      const record = getDownload(id)
      if (!record || (record.state !== 'waiting' && record.state !== 'downloading')) return
      db.prepare("UPDATE downloads SET state = 'paused', user_paused = 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), id)
      release(id)
      const run = runs.get(id)
      if (run && !run.movesOnly) {
        run.stop = 'pause'
        run.controller.abort()
      }
      emitNow(id)
    },

    resume(id) {
      const record = getDownload(id)
      // A row paused on a question only moves on with an answer.
      if (!record || record.state !== 'paused' || record.timing_state === 'ask' || record.login_asked === 1) return
      db.prepare("UPDATE downloads SET state = 'waiting', user_paused = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), id)
      emitNow(id)
      schedule()
    },

    answerCopy(id, answer) {
      const record = getDownload(id)
      if (!record || record.timing_state !== 'ask' || answering.has(id)) return
      const now = new Date().toISOString()
      if (answer === 'keep') {
        db.prepare("UPDATE downloads SET state = 'waiting', timing_answer = 'keep', timing_state = 'checked', updated_at = ? WHERE id = ?").run(now, id)
        emitNow(id)
        schedule()
        return
      }
      db.prepare("UPDATE downloads SET timing_answer = 'switch', updated_at = ? WHERE id = ?").run(now, id)
      void switchOnAnswer(id, () => switchCopy(id, record, 'has broken video timestamps; the person chose another copy'))
    },

    answerLogin(answer) {
      if (answer === 'never') settings.update({ books: { askZlibraryLogin: false } })
      // A row about to hit the limit was covered by the same question.
      for (const run of runs.values()) run.loginAnswer = answer
      const asked = db.prepare('SELECT * FROM downloads WHERE login_asked = 1 AND cleared = 0 ORDER BY position, id').all() as unknown as DownloadRecord[]
      for (const record of asked) {
        if (answering.has(record.id)) continue
        if (answer === 'loggedIn') {
          markLoginAnswered(record.id, record)
          db.prepare("UPDATE downloads SET state = 'waiting', login_asked = 0, updated_at = ? WHERE id = ?").run(new Date().toISOString(), record.id)
          emitNow(record.id)
        } else {
          declineLogin(record.id, record)
          void switchOnAnswer(record.id, () => passLimit(record.id))
          emitNow(record.id)
        }
      }
      if (answer === 'loggedIn') {
        // Rows waiting for tomorrow can go on with the account now.
        for (const id of [...holds.keys()].filter((held) => limitEnds.has(held))) {
          release(id)
          db.prepare('UPDATE downloads SET stage = NULL, updated_at = ? WHERE id = ?').run(new Date().toISOString(), id)
          emitNow(id)
        }
      }
      schedule()
    },

    async cancel(id) {
      if (!getDownload(id) || cancelling.has(id)) return
      cancelling.add(id)
      try {
        release(id)
        const run = runs.get(id)
        if (run) {
          run.stop = 'cancel'
          run.controller.abort()
          await run.promise
        }
        const record = getDownload(id)
        if (!record) return
        if (record.state === 'done') {
          // Nothing to undo: the files are in place (and may be seeding). Cancelling a finished row clears it.
          db.prepare('UPDATE downloads SET cleared = 1 WHERE id = ?').run(id)
        } else {
          try {
            await methods.get(record.method)?.discard(buildJob(record, getItems(id)))
          } catch (error) {
            console.error(`[downloads] discarding #${id} failed`, error)
          }
          await rm(workDirOf(id), { recursive: true, force: true })
          db.prepare('DELETE FROM downloads WHERE id = ?').run(id)
        }
        forget(id)
        events.emit('downloads.removed', { id })
      } finally {
        cancelling.delete(id)
        schedule()
      }
    },

    retry(id) {
      const record = getDownload(id)
      if (!record || record.state !== 'failed') return
      transaction(db, () => {
        db.prepare("UPDATE download_items SET state = 'pending' WHERE download_id = ? AND state = 'failed'").run(id)
        db.prepare(
          "UPDATE downloads SET state = 'waiting', user_paused = 0, failure = CASE WHEN failure = 'fallbackNeedsVpn' AND method = 'torrent' THEN failure END, finished_at = NULL, position = ?, updated_at = ? WHERE id = ?"
        ).run(nextPosition(), new Date().toISOString(), id)
      })
      emitNow(id)
      schedule()
    },

    clear(id) {
      const record = getDownload(id)
      // A row still waiting for its language choice stays: clearing it would drop the question.
      if (!record || record.state !== 'done' || record.tracks_state !== null) return
      db.prepare('UPDATE downloads SET cleared = 1 WHERE id = ?').run(id)
      forget(id)
      events.emit('downloads.removed', { id })
    },

    clearFinished() {
      const finished = "cleared = 0 AND state = 'done' AND tracks_state IS NULL"
      const done = db.prepare(`SELECT id FROM downloads WHERE ${finished}`).all() as { id: number }[]
      db.prepare(`UPDATE downloads SET cleared = 1 WHERE ${finished}`).run()
      for (const { id } of done) {
        forget(id)
        events.emit('downloads.removed', { id })
      }
    },

    async revealPathOf(id) {
      const record = getDownload(id)
      if (!record || record.state !== 'done' || !record.dest_path) throw new AppError('NOT_FOUND', 'This download has no folder yet')
      const folder = record.dest_path
      // The first placed file when it sits right in the row's folder (the movie, an episode of the
      // season, a track of the album): the file manager then opens that folder with it selected.
      // When the person moved or renamed that file since, the folder itself.
      const first = getItems(id, ['done']).find((i) => i.dest_path && dirname(i.dest_path) === folder)?.dest_path
      return first && (await exists(first)) ? first : folder
    },

    async tracks(id) {
      return keeper ? keeper.choice(id) : null
    },

    async keepTracks(request) {
      if (!keeper) return { ok: false, reason: 'changed' }
      return keeper.keep(request)
    },

    async keepAllTracks(request) {
      await keeper?.keepAll(request)
    },

    askTracks(id, later) {
      keeper?.ask(id, later)
    },

    async tracksLibrary() {
      return keeper ? keeper.library() : []
    },

    async tidyLibrary(itemIds) {
      return keeper ? keeper.tidyLibrary(itemIds) : { done: 0, total: 0, failed: 0 }
    },

    downloadedNames() {
      const rows = db.prepare('SELECT DISTINCT release_name FROM history WHERE release_name IS NOT NULL').all() as { release_name: string }[]
      return new Set(rows.map((r) => r.release_name))
    },

    start() {
      if (started || starting) return
      starting = true
      // Quitting never counts as a pause: whatever was running goes back to waiting, in place.
      db.exec("UPDATE downloads SET state = 'waiting' WHERE state = 'downloading'")
      db.exec("UPDATE download_items SET state = 'pending' WHERE state = 'fetching'")
      recovery = recover().catch((error) => console.error('[downloads] startup recovery failed', error))
    },

    async settled() {
      await recovery
      for (;;) {
        const pending = [...runs.values()].map((r) => r.promise)
        if (pending.length === 0) return
        await Promise.all(pending)
      }
    }
  }
}
