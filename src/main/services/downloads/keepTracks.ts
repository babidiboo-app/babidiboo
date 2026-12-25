// Keeping only some languages of a finished film or episode, and giving its tracks clear names (SPEC › Keeping only
// some languages). Once a row is done, its video files are read with the shipped ffmpeg; when one holds audio or
// subtitle tracks outside the wanted languages, or tracks without a clear name, a window asks what to keep. On
// confirm the file is rewritten next to itself by stream copy (nothing is re-encoded), the copy is read back and
// checked, and only then does it replace the original. Files downloaded before this existed are offered once, all
// together (the library window).
import { rename, rm, stat, statfs } from 'node:fs/promises'
import { basename, dirname, extname, join } from 'node:path'
import { canKeep, clearName, defaultKeep, dropsSomething, firstAudio, inferLanguages, keptTracks, needsClearNames, normalLanguage, resolveLanguageRequest, sameTracks, wantedLanguages, type WantedLanguages } from '@shared/tracks'
import type { ExtraLanguages, KeepTracksFailure, KeepTracksResult, Language, LanguageRequest, LibraryFile, LibraryProgress, MediaTrack, TrackChoice } from '@shared/types'
import type { Db } from '../../db/database'
import type { SettingsService } from '../settings'
import { FfmpegUnavailable, locateFfmpeg } from '../audio/ffmpeg'
import { isAbortError, runProcess, type RunProcess } from '../audio/process'
import { parseTitle } from '../releases/parse'
import { parseTracks, type FileTracks } from './streams'
import type { ChosenRelease } from './types'

/** What ffmpeg writes for each kind of file we rewrite. Other files are never offered. */
const FORMATS: Record<string, string> = { '.mkv': 'matroska', '.webm': 'webm', '.mp4': 'mp4', '.m4v': 'mp4', '.mov': 'mov', '.avi': 'avi' }
/** Formats whose players show a track's name from its handler, not only its title. */
const HANDLER_NAMED: Record<string, true> = { mp4: true, mov: true }
/** The rewritten copy may be this much shorter or longer than the original and still count as whole. */
const DURATION_SLACK_S = 1
/** Rows show the rewrite's progress at most this often. */
const PROGRESS_EVERY_MS = 500

/** Three-letter codes files write a language with (ISO 639-2, bibliographic, as Matroska wants them). */
const LANGUAGE_TAGS: Record<string, string> = {
  en: 'eng', fr: 'fre', de: 'ger', nl: 'dut', es: 'spa', it: 'ita', ja: 'jpn', ru: 'rus', uk: 'ukr', pt: 'por', ko: 'kor',
  zh: 'chi', hi: 'hin', ta: 'tam', te: 'tel', pl: 'pol', tr: 'tur', sv: 'swe', no: 'nor', nb: 'nob', da: 'dan', fi: 'fin',
  cs: 'cze', hu: 'hun', el: 'gre', he: 'heb', ar: 'ara', th: 'tha', vi: 'vie', id: 'ind', ro: 'rum', bg: 'bul', hr: 'hrv',
  sr: 'srp', sk: 'slo', ca: 'cat', fa: 'per', ms: 'may', is: 'ice', et: 'est', lv: 'lav', lt: 'lit', sl: 'slv', fil: 'fil'
}

export interface TrackKeeperOptions {
  db: Db
  settings: SettingsService
  binDir: string
  /** The row's extra-languages state changed: send it again. */
  changed: (downloadId: number) => void
  /** Tidying the library went one file further. */
  libraryProgress?: (progress: LibraryProgress) => void
  /** Torrents still sharing a file; rewriting it stops that. Absent: nothing is ever shared. */
  sharing?: { sharesFile(downloadId: number, path: string): boolean; stopSeeding(downloadId: number): Promise<void> }
  run?: RunProcess
  ffmpeg?: () => string
}

export interface TrackKeeper {
  /**
   * A row just finished: its language step opens ('checking'), then asks when one of its files holds extra languages
   * or unclear names, and closes otherwise. Never throws.
   */
  check(downloadId: number): Promise<void>
  /** The row's language step for the Downloads tab; null when there is none (the row is Complete). */
  extraOf(row: RowTracks): ExtraLanguages | null
  /**
   * "Ask me later" (`later`): the window closes and opens again by itself in 30 minutes (and at each start) until it
   * is answered. "Choose languages" (`later` false): it opens now. Nothing is ever decided without an answer.
   */
  ask(downloadId: number, later: boolean): void
  choice(downloadId: number): Promise<TrackChoice | null>
  keep(request: { id: number; itemId: number; keep: number[]; sameForOthers: boolean }): Promise<KeepTracksResult>
  /** "Keep the file as it is": this file (and, with `sameForOthers`, the row's files with the very same tracks) is left alone. */
  keepAll(request: { id: number; itemId: number; sameForOthers: boolean }): Promise<void>
  /** The films and episodes downloaded before, not yet looked at, that are worth tidying. Files with nothing to do are marked looked at. */
  library(): Promise<LibraryFile[]>
  /** Tidies the listed files with the default ticks, one after another; every other file of the library is left as it is. */
  tidyLibrary(itemIds: number[]): Promise<LibraryProgress>
  /**
   * At start: every row still waiting asks again now, rows left working at a crash ask again (their unfinished copy is
   * deleted), rows left checking are checked again.
   */
  recover(): Promise<void>
}

/** The downloads columns the language step lives in. */
export interface RowTracks {
  id: number
  tracks_state: string | null
  tracks_failure: string | null
  tracks_extra: string | null
  tracks_snoozed_until: number | null
}

type RowState = ExtraLanguages['state'] | null
/** What the row says about the file it asks about (the tracks_extra column). */
type ExtraOf = Pick<ExtraLanguages, 'drops' | 'renames'>

/** "Ask me later" opens the window again by itself after this long. */
export const ASK_AGAIN_MS = 30 * 60_000

/** The languages `keep` would remove from a file, spoken and subtitles together, and whether the rest gets clear names. */
function dropsOf(tracks: readonly MediaTrack[], keep: readonly number[], renames: boolean): ExtraOf {
  const dropped = tracks.filter((t) => (t.kind === 'audio' || t.kind === 'subtitle') && t.language !== null && !keep.includes(t.index))
  return { drops: [...new Set(dropped.map((t) => t.language!))], renames }
}

interface Item {
  id: number
  download_id: number
  dest_path: string | null
}

/** What a file would become with the default ticks. */
interface Plan {
  file: FileTracks
  keep: number[]
  drops: boolean
  renames: boolean
}

class KeepFailure extends Error {
  constructor(readonly reason: KeepTracksFailure, message: string) {
    super(message)
  }
}

export const isVideoFile = (path: string): boolean => FORMATS[extname(path).toLowerCase()] !== undefined
/** The copy being written, hidden next to the original so the final rename stays on the same drive. */
export const tempPathOf = (path: string): string => join(dirname(path), `.${basename(path, extname(path))}.babidiboo-tmp${extname(path)}`)

const failureOf = (error: unknown): KeepTracksFailure =>
  error instanceof KeepFailure ? error.reason : (error as NodeJS.ErrnoException).code === 'ENOENT' ? 'notFound' : 'failed'

/** Runs ffmpeg; resolves with its exit code and the first lines it wrote on stderr. */
export type Ffmpeg = (args: string[], options?: { onStdoutLine?: (line: string) => void; signal?: AbortSignal }) => Promise<{ code: number; stderr: string[] }>

export function ffmpegRunner(run: RunProcess, ffmpegPath: () => string): Ffmpeg {
  return async (args, options = {}) => {
    let command: string
    try {
      command = ffmpegPath()
    } catch (error) {
      if (error instanceof FfmpegUnavailable) throw new KeepFailure('converterMissing', error.message)
      throw error
    }
    const stderr: string[] = []
    const code = await run({ command, args, onStdoutLine: options.onStdoutLine, signal: options.signal, onStderrLine: (line) => void (stderr.length < 2000 && stderr.push(line)) })
    return { code, stderr }
  }
}

/** The tracks of a file as ffmpeg reads them. ffmpeg exits with an error when given no output; what it printed about the input is all we need. */
export async function readFileTracks(ffmpeg: Ffmpeg, path: string, signal?: AbortSignal): Promise<FileTracks> {
  const { stderr } = await ffmpeg(['-hide_banner', '-nostdin', '-i', path], { signal })
  const tracks = parseTracks(stderr)
  if (tracks.tracks.length === 0) throw new KeepFailure('failed', `ffmpeg found no tracks in ${path}: ${stderr.at(-1) ?? ''}`)
  return tracks
}

/** The tracks a copy is checked on. ffmpeg writes the chapters of an mp4 or mov as a data track of its own, which the original may not have. */
export const withoutData = (tracks: readonly MediaTrack[]): MediaTrack[] => tracks.filter((t) => t.kind !== 'data')

export interface ReplaceFile {
  path: string
  ffmpeg: Ffmpeg
  /** Options placed before `-i path`. */
  input?: string[]
  /** Options placed between the input and the copy's format. */
  output: string[]
  before: FileTracks
  report: (done: number) => void
  /** Throws when the copy, read back, is not what was meant. */
  check: (after: FileTracks, temp: string) => Promise<void> | void
  /** Runs just before the copy takes the original's place. */
  replacing?: () => Promise<void>
  signal?: AbortSignal
}

/**
 * Writes a new copy of a file next to it with ffmpeg, reads it back and checks it, and only then lets it replace the
 * original: until the rename the original stays untouched (shared by the language step and the picture fix).
 */
export async function replaceFile(job: ReplaceFile): Promise<void> {
  const { path, ffmpeg, before, signal } = job
  const format = FORMATS[extname(path).toLowerCase()]!
  const size = (await stat(path)).size
  const room = await statfs(dirname(path))
  if (room.bavail * room.bsize < size) throw new KeepFailure('noRoom', `Not enough room next to ${path}`)
  const temp = tempPathOf(path)
  const args = ['-hide_banner', '-nostdin', '-y', ...(job.input ?? []), '-i', path, ...job.output, '-f', format, '-progress', 'pipe:1', '-nostats', temp]
  try {
    const { code, stderr } = await ffmpeg(args, {
      signal,
      onStdoutLine: (line) => {
        const match = /^out_time_us=(\d+)/.exec(line)
        if (match && before.durationSeconds) job.report(Math.min(1, Number(match[1]) / 1e6 / before.durationSeconds))
      }
    })
    if (code !== 0) {
      const full = stderr.some((l) => /No space left on device/i.test(l))
      throw new KeepFailure(full ? 'noRoom' : 'failed', `ffmpeg failed rewriting ${path}: ${stderr.at(-1) ?? `exit code ${code}`}`)
    }
    const after = await readFileTracks(ffmpeg, temp, signal)
    if (before.durationSeconds !== null && (after.durationSeconds === null || Math.abs(after.durationSeconds - before.durationSeconds) > DURATION_SLACK_S)) {
      throw new KeepFailure('failed', `The rewritten copy of ${path} is not as long as the original`)
    }
    await job.check(after, temp)
    await job.replacing?.()
    await rename(temp, path)
  } catch (error) {
    await rm(temp, { force: true }).catch(() => undefined)
    throw error
  }
}

export function createTrackKeeper(options: TrackKeeperOptions): TrackKeeper {
  const { db, settings, changed, sharing } = options
  const ffmpeg = ffmpegRunner(options.run ?? runProcess, options.ffmpeg ?? (() => locateFfmpeg(options.binDir)))
  /** Progress of the rewrites in progress, by row. */
  const progress = new Map<number, number>()

  const ITEM_COLUMNS = 'i.id, i.download_id, i.dest_path'
  const VIDEO_ITEM = "d.state = 'done' AND i.state = 'done' AND i.tracks_decided = 0 AND i.item_kind IN ('movie', 'episode') AND i.dest_path IS NOT NULL"

  const itemsOf = (downloadId: number): Item[] =>
    (
      db
        .prepare(`SELECT ${ITEM_COLUMNS} FROM download_items i JOIN downloads d ON d.id = i.download_id WHERE i.download_id = ? AND d.cleared = 0 AND ${VIDEO_ITEM} ORDER BY i.id`)
        .all(downloadId) as unknown as Item[]
    ).filter((i) => isVideoFile(i.dest_path!))

  const decide = (itemId: number) => db.prepare('UPDATE download_items SET tracks_decided = 1 WHERE id = ?').run(itemId)

  /** "Ask me later" timers, by row. */
  const askTimers = new Map<number, NodeJS.Timeout>()
  const stopTimer = (downloadId: number) => {
    clearTimeout(askTimers.get(downloadId))
    askTimers.delete(downloadId)
  }

  /** Every change of step answers or replaces the question: a pending "Ask me later" goes with it. */
  const setRow = (downloadId: number, state: RowState, failure: KeepTracksFailure | null, extra: ExtraOf | null) => {
    stopTimer(downloadId)
    db.prepare('UPDATE downloads SET tracks_state = ?, tracks_failure = ?, tracks_extra = ?, tracks_snoozed_until = NULL WHERE id = ?').run(
      state,
      failure,
      extra ? JSON.stringify(extra) : null,
      downloadId
    )
    changed(downloadId)
  }

  /** What the row's release says the copy speaks: its page when its name said nothing, else its name. */
  const releaseAudio = (downloadId: number): string[] | null => {
    const row = db.prepare('SELECT release FROM downloads WHERE id = ?').get(downloadId) as { release: string | null } | undefined
    if (!row?.release) return null
    try {
      const release = JSON.parse(row.release) as ChosenRelease
      if (release.source !== 'torrent') return null
      return release.audioLanguages ?? parseTitle(release.rawName).audioLanguages ?? null
    } catch {
      return null
    }
  }

  /** What the download was asked for (its own request; the saved settings for rows from before 0805) and the title's language. */
  const askedOf = (downloadId: number): { request: LanguageRequest; original: string | null } => {
    const row = db.prepare('SELECT original_language, languages FROM downloads WHERE id = ?').get(downloadId) as
      | { original_language: string | null; languages: string | null }
      | undefined
    const request: LanguageRequest = row?.languages ? (JSON.parse(row.languages) as LanguageRequest) : settings.get().languages
    return { request, original: row?.original_language ?? null }
  }

  const wanted = (downloadId: number): WantedLanguages => {
    const { request, original } = askedOf(downloadId)
    return wantedLanguages(request, original)
  }

  /** What is ready, as the window names it: the film's row title, or "South Park S01E01" for an episode. */
  const titleOf = (itemId: number): string => {
    const row = db
      .prepare('SELECT d.title, i.item_kind, i.season, i.episode, i.naming FROM download_items i JOIN downloads d ON d.id = i.download_id WHERE i.id = ?')
      .get(itemId) as { title: string; item_kind: string; season: number | null; episode: number | null; naming: string | null }
    if (row.item_kind !== 'episode' || row.season === null || row.episode === null) return row.title
    const show = row.naming ? (JSON.parse(row.naming) as { showTitle?: string }).showTitle : undefined
    const pad = (n: number) => String(n).padStart(2, '0')
    return `${show ?? row.title} S${pad(row.season)}E${pad(row.episode)}`
  }

  /** The tracks of one item's file, with the spoken languages its release names filled in. */
  async function read(item: Item): Promise<FileTracks> {
    const file = await readFileTracks(ffmpeg, item.dest_path!)
    return { ...file, tracks: inferLanguages(file.tracks, releaseAudio(item.download_id)) }
  }

  function planOf(file: FileTracks, languages: WantedLanguages): Plan {
    const keep = defaultKeep(file.tracks, languages)
    return { file, keep, drops: dropsSomething(file.tracks, keep), renames: needsClearNames(file.tracks) }
  }

  /** The first file of the row worth asking about, with its tracks; files with nothing to do are marked decided. */
  async function nextFile(downloadId: number): Promise<{ item: Item; plan: Plan; rest: Item[] } | null> {
    const items = itemsOf(downloadId)
    const languages = wanted(downloadId)
    for (const [n, item] of items.entries()) {
      let file: FileTracks
      try {
        file = await read(item)
      } catch (error) {
        // A file that cannot be read (moved, deleted, not a video) is simply not offered.
        console.warn(`[downloads] could not read the tracks of ${item.dest_path}`, error instanceof Error ? error.message : error)
        continue
      }
      const plan = planOf(file, languages)
      if (plan.drops || plan.renames) return { item, plan, rest: items.slice(n + 1) }
      decide(item.id)
    }
    return null
  }

  /** The row asks about its next file worth asking about, or its language step is over. */
  async function refreshOffer(downloadId: number, failure: KeepTracksFailure | null): Promise<void> {
    const next = await nextFile(downloadId)
    if (next) setRow(downloadId, 'offer', failure, dropsOf(next.plan.file.tracks, next.plan.keep, next.plan.renames))
    else setRow(downloadId, null, failure, null)
  }

  async function check(downloadId: number): Promise<void> {
    try {
      const items = itemsOf(downloadId)
      if (items.length === 0) return
      // "Never ask": the files stay exactly as they are.
      if (settings.get().languages.extraLanguages === 'never') {
        for (const item of items) decide(item.id)
        return
      }
      // Set before the first wait, so the row never shows Complete while its files are being read.
      setRow(downloadId, 'checking', null, null)
      await refreshOffer(downloadId, null)
    } catch (error) {
      console.error(`[downloads] checking the languages of #${downloadId} failed`, error)
      // Nothing could be read: the files stay as they are and the row does not wait for an answer it cannot ask.
      setRow(downloadId, null, null, null)
    }
  }

  /** The ffmpeg options that give each kept audio and subtitle track its clear name and language, and pick the spoken track players start with. */
  function namingArgs(kept: readonly MediaTrack[], audioLanguage: string | null, format: string, appLanguage: Language): string[] {
    const args: string[] = []
    const first = firstAudio(kept, audioLanguage)
    let a = 0
    for (const [n, track] of kept.entries()) {
      const name = clearName(track, appLanguage)
      const tag = track.language ? (LANGUAGE_TAGS[track.language] ?? (track.language.length === 3 ? track.language : null)) : null
      if (tag) args.push(`-metadata:s:${n}`, `language=${tag}`)
      if (name) {
        args.push(`-metadata:s:${n}`, `title=${name}`)
        if (HANDLER_NAMED[format]) args.push(`-metadata:s:${n}`, `handler_name=${name}`)
      }
      if (track.kind === 'audio') {
        args.push(`-disposition:a:${a}`, track === first ? '+default' : '-default')
        a++
      }
    }
    return args
  }

  /** Rewrites one file keeping `keep` with clear names; the original stays untouched unless the checked copy replaces it. */
  async function rewrite(
    downloadId: number,
    path: string,
    before: FileTracks,
    keep: number[],
    audioLanguage: string | null,
    report: (done: number) => void
  ): Promise<void> {
    const kept = keptTracks(before.tracks, keep)
    const output: string[] = []
    for (const t of kept) output.push('-map', `0:${t.index}`)
    output.push('-c', 'copy', '-map_metadata', '0', '-map_chapters', '0')
    output.push(...namingArgs(kept, audioLanguage, FORMATS[extname(path).toLowerCase()]!, settings.get().language))
    await replaceFile({
      path,
      ffmpeg,
      output,
      before,
      report,
      check: (after) => {
        const copied = withoutData(after.tracks)
        const whole =
          copied.length === kept.length &&
          copied.every((t, i) => t.kind === kept[i]!.kind && t.codec === kept[i]!.codec && (kept[i]!.language === null || t.language === kept[i]!.language))
        if (!whole) throw new KeepFailure('failed', `The rewritten copy of ${path} does not hold what was kept`)
      },
      replacing: async () => {
        if (sharing?.sharesFile(downloadId, path)) await sharing.stopSeeding(downloadId)
      }
    })
  }

  /** The row's other files with the very same tracks as `first`. */
  async function sameAs(items: Item[], itemId: number, first: FileTracks): Promise<{ item: Item; file: FileTracks }[]> {
    const out: { item: Item; file: FileTracks }[] = []
    for (const other of items.filter((i) => i.id !== itemId)) {
      const file = await read(other).catch(() => null)
      if (file && sameTracks(file.tracks, first.tracks)) out.push({ item: other, file })
    }
    return out
  }

  /** Every film and episode file not looked at yet, whatever the Downloads tab still lists, except rows already asking. */
  const libraryItems = (): Item[] =>
    (
      db
        .prepare(`SELECT ${ITEM_COLUMNS} FROM download_items i JOIN downloads d ON d.id = i.download_id WHERE ${VIDEO_ITEM} AND d.tracks_state IS NULL ORDER BY d.finished_at, i.id`)
        .all() as unknown as Item[]
    ).filter((i) => isVideoFile(i.dest_path!))

  return {
    check,

    extraOf(row) {
      const state = row.tracks_state
      if (state !== 'checking' && state !== 'offer' && state !== 'working') return null
      const extra: ExtraOf = row.tracks_extra ? (JSON.parse(row.tracks_extra) as ExtraOf) : { drops: [], renames: false }
      return {
        state,
        progress: state === 'working' ? (progress.get(row.id) ?? 0) : 0,
        failure: (row.tracks_failure as KeepTracksFailure | null) ?? null,
        askAt: state === 'offer' ? row.tracks_snoozed_until : null,
        drops: extra.drops,
        renames: extra.renames
      }
    },

    ask(downloadId, later) {
      const row = db.prepare('SELECT tracks_state FROM downloads WHERE id = ? AND cleared = 0').get(downloadId) as { tracks_state: string | null } | undefined
      if (row?.tracks_state !== 'offer') return
      stopTimer(downloadId)
      const askAt = later ? Date.now() + ASK_AGAIN_MS : null
      db.prepare('UPDATE downloads SET tracks_snoozed_until = ? WHERE id = ?').run(askAt, downloadId)
      if (askAt !== null) {
        const timer = setTimeout(() => {
          askTimers.delete(downloadId)
          db.prepare("UPDATE downloads SET tracks_snoozed_until = NULL WHERE id = ? AND tracks_state = 'offer'").run(downloadId)
          changed(downloadId)
        }, ASK_AGAIN_MS)
        // Never what keeps the app running.
        timer.unref?.()
        askTimers.set(downloadId, timer)
      }
      changed(downloadId)
    },

    async choice(downloadId) {
      const next = await nextFile(downloadId)
      if (!next) {
        const row = db.prepare('SELECT tracks_state FROM downloads WHERE id = ?').get(downloadId) as { tracks_state: string | null } | undefined
        if (row?.tracks_state === 'offer') setRow(downloadId, null, null, null)
        return null
      }
      const path = next.item.dest_path!
      const sizeBytes = (await stat(path)).size
      const room = await statfs(dirname(path)).catch(() => null)
      const appLanguage = settings.get().language
      const names: Record<number, string> = {}
      for (const track of next.plan.file.tracks) {
        const name = clearName(track, appLanguage)
        if (name) names[track.index] = name
      }
      const { request, original } = askedOf(downloadId)
      return {
        downloadId,
        itemId: next.item.id,
        title: titleOf(next.item.id),
        asked: resolveLanguageRequest(request, original),
        original: normalLanguage(original),
        fileName: basename(path),
        sizeBytes,
        tracks: next.plan.file.tracks,
        keep: next.plan.keep,
        sameIn: (await sameAs(next.rest, next.item.id, next.plan.file)).length,
        sharing: sharing?.sharesFile(downloadId, path) ?? false,
        lowSpace: room !== null && room.bavail * room.bsize < sizeBytes,
        renames: next.plan.renames,
        names
      }
    },

    async keep({ id, itemId, keep, sameForOthers }) {
      const items = itemsOf(id)
      const item = items.find((i) => i.id === itemId)
      const state = (db.prepare('SELECT tracks_state FROM downloads WHERE id = ?').get(id) as { tracks_state: string | null } | undefined)?.tracks_state
      if (!item || state === 'working') return { ok: false, reason: 'changed' }
      let first: FileTracks
      try {
        first = await read(item)
      } catch (error) {
        return { ok: false, reason: error instanceof KeepFailure && error.reason === 'converterMissing' ? 'converterMissing' : 'notFound' }
      }
      if (!canKeep(first.tracks, keep, needsClearNames(first.tracks))) return { ok: false, reason: 'changed' }
      const targets = [{ item, file: first }, ...(sameForOthers ? await sameAs(items, itemId, first) : [])]
      const audioLanguage = wanted(id).audio
      progress.set(id, 0)
      setRow(id, 'working', null, dropsOf(first.tracks, keep, needsClearNames(first.tracks)))
      let failure: KeepTracksFailure | null = null
      let lastAt = 0
      for (const [n, target] of targets.entries()) {
        try {
          await rewrite(id, target.item.dest_path!, target.file, keep, audioLanguage, (done) => {
            progress.set(id, (n + done) / targets.length)
            if (Date.now() - lastAt < PROGRESS_EVERY_MS) return
            lastAt = Date.now()
            changed(id)
          })
          decide(target.item.id)
        } catch (error) {
          failure = failureOf(error)
          if (!isAbortError(error)) console.error(`[downloads] keeping only some tracks of ${target.item.dest_path} failed`, error)
          break
        }
      }
      progress.delete(id)
      await refreshOffer(id, failure)
      return failure ? { ok: false, reason: failure } : { ok: true }
    },

    async keepAll({ id, itemId, sameForOthers }) {
      const items = itemsOf(id)
      const item = items.find((i) => i.id === itemId)
      if (item) {
        decide(item.id)
        if (sameForOthers) {
          const first = await read(item).catch(() => null)
          if (first) for (const other of await sameAs(items, itemId, first)) decide(other.item.id)
        }
      }
      await refreshOffer(id, null)
    },

    async library() {
      const out: LibraryFile[] = []
      const languagesOf = new Map<number, WantedLanguages>()
      for (const item of libraryItems()) {
        let file: FileTracks
        try {
          file = await read(item)
        } catch {
          // Moved or deleted since: nothing to tidy, and nothing to ask about again.
          decide(item.id)
          continue
        }
        if (!languagesOf.has(item.download_id)) languagesOf.set(item.download_id, wanted(item.download_id))
        const plan = planOf(file, languagesOf.get(item.download_id)!)
        if (!plan.drops && !plan.renames) {
          decide(item.id)
          continue
        }
        const dropped = file.tracks.filter((t) => (t.kind === 'audio' || t.kind === 'subtitle') && !plan.keep.includes(t.index))
        out.push({
          itemId: item.id,
          fileName: basename(item.dest_path!),
          dropsAudio: [...new Set(dropped.filter((t) => t.kind === 'audio').map((t) => t.language!))],
          dropsSubtitles: [...new Set(dropped.filter((t) => t.kind === 'subtitle').map((t) => t.language))],
          renames: plan.renames || plan.drops
        })
      }
      return out
    },

    async tidyLibrary(itemIds) {
      const items = libraryItems()
      const chosen = items.filter((i) => itemIds.includes(i.id))
      for (const item of items) if (!itemIds.includes(item.id)) decide(item.id)
      const report: LibraryProgress = { done: 0, total: chosen.length, failed: 0 }
      options.libraryProgress?.({ ...report })
      for (const item of chosen) {
        try {
          const file = await read(item)
          const languages = wanted(item.download_id)
          const plan = planOf(file, languages)
          if (plan.drops || plan.renames) await rewrite(item.download_id, item.dest_path!, file, plan.keep, languages.audio, () => undefined)
        } catch (error) {
          report.failed++
          if (!isAbortError(error)) console.error(`[downloads] tidying ${item.dest_path} failed`, error)
        }
        // Done or failed, the file is not asked about again: the library window is a one-time offer.
        decide(item.id)
        report.done++
        options.libraryProgress?.({ ...report })
      }
      return report
    },

    async recover() {
      // Each start asks again about every file still waiting, "Ask me later" or not.
      db.exec("UPDATE downloads SET tracks_snoozed_until = NULL WHERE tracks_state = 'offer'")
      const working = db.prepare("SELECT id FROM downloads WHERE tracks_state = 'working'").all() as { id: number }[]
      for (const { id } of working) {
        for (const item of itemsOf(id)) await rm(tempPathOf(item.dest_path!), { force: true }).catch(() => undefined)
        // Asked again from the files as they are: the person's half-applied unticks are not the new defaults.
        await refreshOffer(id, null).catch((error) => {
          console.error(`[downloads] checking the languages of #${id} again failed`, error)
          setRow(id, null, null, null)
        })
      }
      // A start in the middle of reading the files: read them again.
      const checking = db.prepare("SELECT id FROM downloads WHERE tracks_state = 'checking' AND cleared = 0").all() as { id: number }[]
      db.exec("UPDATE downloads SET tracks_state = NULL WHERE tracks_state = 'checking'")
      for (const { id } of checking) void check(id)
    }
  }
}
