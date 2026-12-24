// YouTube Music downloads (slice: music-fetch). Finds the matching track (length within 5 s or
// 3 %, strict version words, ~6 s between requests, back off on a rate limit), fetches audio with
// yt-dlp (self-updating standalone binary, see ytdlp-install.ts), writes tags and the full-size
// cover with ffmpeg, and continues an album at the next track after a restart. Any YouTube failure
// is final for this method: the queue keeps the songs that arrived and gets the rest from torrents.
import { mkdir, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { isAbsolute, join, parse } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { z } from 'zod'
import { isAppError } from '@shared/errors'
import type { AlbumView, DownloadStage, FailureCode } from '@shared/types'
import type { ServiceDeps } from '../deps'
import { MethodFailure, type DownloadJob, type DownloadMethod, type FetchedFile, type MethodProgress } from '../downloads/types'
import type { MusicCatalog } from '../music-catalog'
import { createMatcher, type YtMatch } from './matcher'
import type { Candidate, WantedTrack } from './matching'
import { FfmpegUnavailable, locateFfmpeg } from '../audio/ffmpeg'
import { abortError, isAbortError, runProcess, type RunProcess } from '../audio/process'
import { fetchFullCover, ffmpegTagArgs, type TrackTags } from '../audio/tagging'
import { createYtDlpInstall } from './ytdlp-install'
import { classifyFailure, parseProgress, ytDlpArgs } from './ytdlp-run'
import { startDnsSocks } from '../../http/dnsSocks'
import { createYtMusicApi, type Recipes } from './ytmusic'
import { bundledRecipe } from './recipe'

export type { YtMatch } from './matcher'
export type { Candidate, WantedTrack } from './matching'

export interface MusicFetcher extends DownloadMethod {
  kind: 'ytmusic'
  /**
   * The YouTube Music video for a track, or null when none passes the strict rules (the caller then
   * falls back to torrents). Tracks that name their album are looked for on that album's page first:
   * one album lookup serves every track of the album. Rejects with AppError NETWORK / SERVICE_BUSY.
   */
  match(input: { artist: string; title: string; album: string; durationSeconds: number | null }): Promise<YtMatch | null>
  /**
   * A song the music catalog does not list, looked for on YouTube Music by its names alone (an imported
   * line): null when no result passes. `album` is '' when unknown. Rejects with AppError NETWORK.
   */
  byName(input: WantedTrack): Promise<Candidate | null>
  /**
   * Makes sure yt-dlp is there and up to date: downloads it when missing, otherwise checks GitHub when
   * the daily check is due. Cheap to call often; run at startup (fetch also calls it).
   */
  ensureTools(): Promise<void>
  /** Waits for the next free YouTube Music slot (one request every 6 s), shared by everything that asks YouTube Music. */
  pace(): Promise<void>
}

export interface MusicFetcherOptions {
  run?: RunProcess
  platform?: NodeJS.Platform
  arch?: string
  now?: () => number
  sleep?: (ms: number, signal?: AbortSignal) => Promise<void>
  /** Minimum gap between two requests to YouTube (lookups and downloads). SPEC: about 6 seconds. */
  paceMs?: number
  /** The YouTube Music search recipe in use (services/index.ts: the RecipeBook); the bundled one by default. */
  recipes?: Recipes
  /** The --proxy URL yt-dlp gets (tests); by default a local SOCKS5 proxy resolving with private DNS. */
  ytDlpProxy?: () => Promise<string>
}

/** What a finished track looks like to the next start. Saved in downloads.method_state. */
interface FetchState {
  /** itemId → staged file of every track that finished (downloaded and tagged). */
  done: Record<string, string>
}

const PACE_MS = 6000
/** After a rate limit, no YouTube download starts for this long (doubling per strike up to the max); the rows fall back meanwhile. */
const RATE_LIMIT_BASE_MS = 10 * 60_000
const RATE_LIMIT_MAX_MS = 60 * 60_000
/** MusicBrainz stayed busy for the whole of its patience (5 min): the row waits this long, then starts again by itself. */
export const CATALOG_BUSY_RETRY_MS = 2 * 60_000

interface Helpers {
  /** The shipped ffmpeg: tags the files and is handed to yt-dlp. */
  ffmpeg: string
  jsRuntime: string
  /** Extra environment for yt-dlp (makes the Electron binary act as plain Node). */
  env: Record<string, string>
}

interface ItemRow {
  id: number
  recording_id: string | null
  album_id: string | null
  title: string
}

const stateSchema = z.object({ done: z.record(z.string(), z.string()) })

function readState(raw: unknown): FetchState {
  const parsed = stateSchema.safeParse(raw)
  return { done: parsed.success ? { ...parsed.data.done } : {} }
}

const exists = (path: string): Promise<boolean> =>
  stat(path).then(
    () => true,
    () => false
  )

/** Any error from a helper step as the failure word the row shows. */
function toFailure(error: unknown, what: string): Error {
  if (error instanceof MethodFailure || isAbortError(error)) return error as Error
  if (isAppError(error) && (error.code === 'NETWORK' || error.code === 'SERVICE_BUSY'))
    return new MethodFailure('network', `${what}: ${error.message}`)
  return new MethodFailure('unknown', `${what}: ${error instanceof Error ? error.message : String(error)}`)
}

export function createMusicFetcher(deps: ServiceDeps, catalog: MusicCatalog, options: MusicFetcherOptions = {}): MusicFetcher {
  const {
    run = runProcess,
    platform = process.platform,
    arch = process.arch,
    now = Date.now,
    sleep = (ms, signal) => delay(ms, undefined, { signal }),
    paceMs = PACE_MS,
    recipes = { current: bundledRecipe, bundled: bundledRecipe }
  } = options
  const exe = platform === 'win32' ? '.exe' : ''

  // Start of the last request to YouTube + paceMs. A caller takes the next free slot at once, so
  // concurrent callers queue behind each other.
  let nextSlot = 0
  async function pace(signal?: AbortSignal): Promise<void> {
    const at = Math.max(now(), nextSlot)
    nextSlot = at + paceMs
    if (at > now()) await sleep(at - now(), signal).catch(() => Promise.reject(signal?.aborted ? abortError() : undefined))
  }

  const install = createYtDlpInstall({ db: deps.db, http: deps.http, dir: join(deps.paths.userData, 'yt-dlp'), run, platform, arch, now })
  // yt-dlp has no DNS setting: it sends every site name to this local proxy, which looks it up with
  // the app's private DNS. Started on first use, kept for the app's lifetime.
  let proxy: Promise<string> | null = null
  const ytDlpProxy =
    options.ytDlpProxy ??
    (() =>
      (proxy ??= startDnsSocks(deps.dns.lookup).then(
        (socks) => socks.url,
        (error: unknown) => {
          proxy = null
          throw error
        }
      )))
  const matcher = createMatcher(createYtMusicApi(deps.http, () => pace(), () => new Date(now()), recipes), now)

  // After YouTube says "try again later" nothing is asked of it until the wait is over; each repeat doubles the wait.
  let blockedUntil = 0
  let strikes = 0

  const itemRow = deps.db.prepare('SELECT id, recording_id, album_id, title FROM download_items WHERE id = ? AND download_id = ?')

  async function helperPaths(): Promise<Helpers> {
    let ffmpeg: string
    try {
      ffmpeg = locateFfmpeg(deps.paths.bin, platform, arch)
    } catch (error) {
      throw new MethodFailure(error instanceof FfmpegUnavailable ? 'converterMissing' : 'unknown', error instanceof Error ? error.message : String(error))
    }
    const deno = join(deps.paths.bin, `deno${exe}`)
    // SPEC: try the JavaScript engine built into Electron first; a shipped deno takes over only when present.
    const hasDeno = await exists(deno)
    return {
      ffmpeg,
      jsRuntime: hasDeno ? `deno:${deno}` : `node:${process.execPath}`,
      env: hasDeno ? {} : { ELECTRON_RUN_AS_NODE: '1' }
    }
  }

  async function videoFor(job: DownloadJob, row: ItemRow, wanted: WantedTrack): Promise<string> {
    const listed = job.release.source === 'youtubeMusic' ? job.release.tracks?.find((track) => track.recordingId === row.recording_id) : undefined
    if (listed) return listed.videoId
    // One song grab: the release names its one video.
    if (job.items.length === 1 && job.release.source === 'youtubeMusic' && job.release.videoId) return job.release.videoId
    const found = await matcher.match(wanted).catch((error) => Promise.reject(toFailure(error, 'Looking up the track')))
    if (!found) throw new MethodFailure('noSource', `No YouTube Music match for ${wanted.artist} - ${wanted.title}`)
    return found.videoId
  }

  function tagsFor(album: AlbumView, row: ItemRow, index: number, itemCount: number): { tags: TrackTags; wanted: WantedTrack } {
    const track = album.tracks.find((candidate) => candidate.recordingId === row.recording_id)
    const disc = track?.disc ?? 1
    const onDisc = album.tracks.filter((candidate) => candidate.disc === disc).length
    const year = /^\d{4}/.exec(album.year)?.[0] ?? null
    const title = track?.title ?? row.title
    return {
      tags: {
        title,
        artist: album.artist,
        album: album.title,
        track: track?.position ?? index + 1,
        trackTotal: track ? onDisc : itemCount,
        disc,
        discTotal: new Set(album.tracks.map((candidate) => candidate.disc)).size || 1,
        year
      },
      wanted: {
        artist: album.artist,
        title,
        album: album.title,
        durationSeconds: track?.lengthMs ? Math.round(track.lengthMs / 1000) : null
      }
    }
  }

  function namedTags(song: Extract<DownloadJob['target'], { kind: 'ytmSong' }>): { tags: TrackTags; wanted: WantedTrack } {
    return {
      tags: { title: song.title, artist: song.artist, album: song.album ?? song.title, track: 1, trackTotal: 1, disc: 1, discTotal: 1, year: null },
      wanted: { artist: song.artist, title: song.title, album: song.album ?? '', durationSeconds: song.durationSeconds }
    }
  }

  async function fetch(job: DownloadJob, report: (p: MethodProgress) => void, signal: AbortSignal): Promise<FetchedFile[]> {
    const dir = job.workDir
    await mkdir(dir, { recursive: true })
    const state = readState(job.methodState)
    const rows = job.items.map((item) => {
      const row = itemRow.get(item.itemId, job.downloadId) as ItemRow | undefined
      if (!row) throw new MethodFailure('unknown', `Download item ${item.itemId} is missing`)
      return row
    })
    // A song the catalog does not list is tagged with the names it was found under, and has no cover.
    const named = job.target.kind === 'ytmSong' ? job.target : null
    const albumId = named ? null : (rows.find((row) => row.album_id)?.album_id ?? ('albumId' in job.target ? job.target.albumId : null))
    if (!named && !albumId) throw new MethodFailure('unknown', 'The songs name no album')
    // The album page (cached for a day when it was just open) can wait on a busy MusicBrainz for minutes:
    // the row says it is looking, and a MusicBrainz that stays busy puts it on hold, never fails it.
    report({ progress: job.items.filter((item) => state.done[String(item.itemId)]).length / job.items.length, stage: 'searching', methodState: { done: { ...state.done } } })
    const album = albumId
      ? await catalog.album(albumId, signal).catch((error) => {
          if (signal.aborted) throw abortError()
          if (isAppError(error) && error.code === 'SERVICE_BUSY') throw new MethodFailure('serviceRefused', `Reading the album: ${error.message}`, CATALOG_BUSY_RETRY_MS)
          throw toFailure(error, 'Reading the album')
        })
      : null
    const helpers = await helperPaths()

    const total = job.items.length
    const files: FetchedFile[] = []
    let cover: string | null = null

    for (const [index, item] of job.items.entries()) {
      if (signal.aborted) throw abortError()
      const row = rows[index]!
      const kept = state.done[String(item.itemId)]
      if (kept && (await exists(kept))) {
        files.push({ itemId: item.itemId, path: kept })
        continue
      }
      delete state.done[String(item.itemId)]
      const finished = files.length
      const last = index === total - 1
      // Once part of the album is in, the row stays on "downloading" with its percentage while the next song
      // is looked up, linked and tagged; only the first song's lookup and the last song's tagging say so.
      const send = (stage: DownloadStage, within: number): void => {
        const progress = (finished + within) / total
        const shown = progress > 0 && !(last && stage === 'preparing') ? 'downloading' : stage
        report({ progress, stage: shown, methodState: { done: { ...state.done } } })
      }
      send('searching', 0)

      // The track that was in progress when the app closed starts again from its beginning.
      for (const name of await readdir(dir)) if (name.startsWith(`${item.itemId}.`)) await rm(join(dir, name), { force: true })

      const { tags, wanted } = album ? tagsFor(album, row, index, total) : namedTags(named!)
      const videoId = await videoFor(job, row, wanted)
      send('resolving', 0)
      if (cover === null) cover = albumId ? await prepareCover(dir, albumId) : ''

      if (now() < blockedUntil) throw new MethodFailure('serviceRefused', 'YouTube asked us to wait before more downloads')
      await pace(signal)
      const raw = await downloadAudio(videoId, dir, item.itemId, helpers, (fraction) => send('downloading', fraction * 0.9), signal)
      const out = join(dir, `${item.itemId}.m4a`)
      send('preparing', 0.9)
      await writeTags(helpers.ffmpeg, raw, out, cover, tags, signal)
      await rm(raw, { force: true })

      strikes = 0
      state.done[String(item.itemId)] = out
      files.push({ itemId: item.itemId, path: out })
      send('preparing', 1)
    }
    if (cover) await rm(cover, { force: true })
    return files
  }

  /** The album's full-size cover in the staging folder; '' when there is none. */
  async function prepareCover(dir: string, albumId: string): Promise<string> {
    for (const extension of ['jpg', 'png']) if (await exists(join(dir, `cover.${extension}`))) return join(dir, `cover.${extension}`)
    const found = await fetchFullCover(deps.http, albumId).catch((error) => Promise.reject(toFailure(error, 'Fetching the cover')))
    if (!found) return ''
    const path = join(dir, `cover.${found.extension}`)
    await writeFile(path, found.bytes)
    return path
  }

  async function downloadAudio(
    videoId: string,
    dir: string,
    itemId: number,
    helpers: Helpers,
    onFraction: (fraction: number) => void,
    signal: AbortSignal
  ): Promise<string> {
    let proxyUrl: string
    try {
      await install.ensure()
      proxyUrl = await ytDlpProxy()
    } catch (error) {
      throw toFailure(error, 'Getting yt-dlp')
    }
    const stderr: string[] = []
    let last = 0
    const code = await install
      .lease((binary) =>
        run({
          command: binary,
          args: ytDlpArgs({
            videoId,
            outputStem: join(dir, `${itemId}.raw`),
            ffmpegLocation: helpers.ffmpeg,
            jsRuntime: helpers.jsRuntime,
            proxy: proxyUrl
          }),
          env: { ...helpers.env, PYTHONUTF8: '1' },
          signal,
          onStdoutLine: (line) => {
            const fraction = parseProgress(line)
            if (fraction !== null && fraction - last >= 0.01) onFraction((last = fraction))
          },
          onStderrLine: (line) => {
            stderr.push(line)
            if (stderr.length > 40) stderr.shift()
          }
        })
      )
      .catch((error) => {
        if (isAbortError(error)) throw error
        throw new MethodFailure('unknown', `yt-dlp could not start: ${error instanceof Error ? error.message : String(error)}`)
      })
    if (code !== 0) {
      const failure = classifyFailure(stderr)
      if (failure.rateLimited) {
        // Not asked again for a while; the row itself falls back to torrents rather than waiting.
        strikes++
        blockedUntil = now() + Math.min(RATE_LIMIT_BASE_MS * 2 ** (strikes - 1), RATE_LIMIT_MAX_MS)
      }
      throw new MethodFailure(failure.code, failure.message)
    }
    const produced = (await readdir(dir)).find((name) => name.startsWith(`${itemId}.raw.`))
    if (!produced) throw new MethodFailure('unknown', 'yt-dlp finished but left no file')
    return join(dir, produced)
  }

  async function writeTags(
    ffmpeg: string,
    input: string,
    output: string,
    cover: string | null,
    tags: TrackTags,
    signal: AbortSignal
  ): Promise<void> {
    const stderr: string[] = []
    const code = await run({
      command: ffmpeg,
      args: ffmpegTagArgs({ input, output, cover: cover || null, tags }),
      signal,
      onStderrLine: (line) => stderr.push(line)
    }).catch((error) => {
      if (isAbortError(error)) throw error
      throw new MethodFailure('unknown', `ffmpeg could not start: ${error instanceof Error ? error.message : String(error)}`)
    })
    if (code !== 0) throw new MethodFailure(classifyFailure(stderr).code, `ffmpeg failed: ${stderr.at(-1) ?? code}`)
  }

  return {
    kind: 'ytmusic',
    match: (input) => matcher.match(input),
    byName: (input) => matcher.byName(input),
    ensureTools: () => install.ensure(),
    pace: () => pace(),
    fetch,
    async finished(job) {
      const { done } = readState(job.methodState)
      const files: FetchedFile[] = []
      for (const item of job.items) {
        const path = done[String(item.itemId)]
        if (path && (await exists(path))) files.push({ itemId: item.itemId, path })
      }
      return files
    },
    async discard(job) {
      // Everything this job fetched lives in its own folder; never remove a root.
      if (isAbsolute(job.workDir) && parse(job.workDir).root !== job.workDir) await rm(job.workDir, { recursive: true, force: true })
    }
  }
}
