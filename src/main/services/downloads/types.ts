// Contract between the downloads queue and the ways of fetching a grab (torrent, debrid, YouTube
// Music, Z-Library). The queue owns rows, order, pause/resume, retries and the final move; a method
// only fetches bytes into a folder and reports progress.
import type { BookKind, DownloadMethodKind, DownloadRow, DownloadStage, FailureCode, GrabTarget, KeepTracksResult, LanguageRequest, LibraryFile, LibraryProgress, MediaKind, TrackChoice, ZlibraryLimitAnswer } from '@shared/types'

/** The release a grab settled on. Stored as JSON in downloads.release. */
export type ChosenRelease =
  | {
      source: 'torrent'
      rawName: string
      site: string
      /** Magnet link or .torrent URL; at least one is set. */
      magnet: string | null
      torrentUrl: string | null
      infohash: string | null
      private: boolean
      sizeBytes: number | null
      /** The languages the copy's page said it speaks, when its name says none (see RawRelease). Absent before 0.1.16. */
      audioLanguages?: string[]
    }
  | {
      source: 'youtubeMusic'
      videoId: string
      title: string
      durationSeconds: number
      /** Album grabs: one matched video per song item, in album order. videoId etc. above describe the first. */
      tracks?: { recordingId: string; videoId: string; title: string; durationSeconds: number }[]
    }
  | {
      source: 'zlibrary'
      /** The site's own id and hash of the copy. */
      id: string
      hash: string
      /** Site path a visitor downloads from ("/dl/…"); null when the site gave none (only an account can fetch it). */
      dl: string | null
      title: string
      author: string | null
      /** Lowercase, without the dot. */
      extension: string
      sizeBytes: number | null
      md5: string | null
      /** Set by the queue once the person answered the daily-limit question for this copy: it is never asked again for it. */
      loginAnswered?: boolean
    }

/** One file the grab must produce (a movie, an episode, a song). Carries what file matching needs, so every route matches the same way. */
export interface JobItem {
  itemId: number
  kind: 'movie' | 'episode' | 'song' | 'book'
  /** Episode, song or book title. */
  title: string
  season: number | null
  episode: number | null
  /** Index in the torrent / debrid file list once known (ranking or file matching sets it). */
  fileIndex: number | null
  /** Songs: the album the song is wanted from, so a copy of many albums gives the file from that album's folder. */
  album?: string | null
  /**
   * Books: what finds the right file in a copy of many. `volume` null = a book on its own; `titles` = every name of the book or series.
   * `audio` = the book read aloud: all the sound files of the copy, one FetchedFile each, in order. `part` (from 1) = only
   * that one of them.
   */
  book?: { kind: BookKind; volume: number | null; titles: string[]; authors: string[]; audio?: boolean; part?: number }
}

export interface DownloadJob {
  downloadId: number
  title: string
  media: MediaKind
  target: GrabTarget
  release: ChosenRelease
  items: JobItem[]
  /** Opaque state this method saved earlier (resume after restart); null on first start. */
  methodState: unknown
  /** Hidden folder the queue created for this job (<userData>/staging/<downloadId>); fetch writes here. */
  workDir: string
  /**
   * Films and episodes on a copy not yet accepted: call it with the start of the first wanted video file (a file in
   * workDir holding its first PEEK_BYTES, or the whole file when smaller) before fetching the rest, reporting
   * stage 'checking' meanwhile. It throws MethodFailure('brokenTimestamps') when the queue should move to the next
   * copy, and the queue's hold error when a hand-picked row must ask first; it returns when the copy is good,
   * cannot be judged, or must be kept anyway. Undefined: fetch without checking (music, a copy already checked or kept).
   */
  checkHead?: (path: string, signal: AbortSignal) => Promise<void>
}

export interface MethodProgress {
  /** 0–1 for the whole job. 0 until something is really measured. */
  progress: number
  /**
   * What the method is doing now. Report a new stage the moment it changes, and 'downloading' only
   * once bytes reach this computer: until then the row shows an honest busy state, not "0 %".
   */
  stage: DownloadStage
  /** Bytes per second, when the route knows it. */
  speed?: number
  /** Seconds left at that speed, when known. */
  eta?: number
  /** Epoch ms when the method drops this copy because nothing moved (see stallWatch); absent while bytes flow. */
  giveUpAt?: number
  /** Persisted to downloads.method_state for resume. */
  methodState?: unknown
}

/**
 * A copy that has not received a single byte for this long will never arrive (no one shares it): the
 * method fails it with `noSource` and the queue moves on to the next copy Auto had.
 */
export const NO_START_MS = 10 * 60_000

/**
 * Once bytes have arrived, a copy whose amount has not grown for this long is stuck (its sharers left): the
 * method fails it with `noSource` too. Slow is not stalled: any growth restarts the wait.
 */
export const NO_PROGRESS_MS = 20 * 60_000

/** A started copy shows its give-up countdown only after standing still this long, not on every pause. */
const SHOW_STALL_MS = 60_000

/**
 * Tracks how long a copy has stood still. Call it on every status with whether it is asking for bytes
 * (not paused or checking its files), whether anything has started, and the amount so far (anything that
 * only grows). Returns when to give up, or undefined while it moves or is not asking.
 */
export function stallWatch(now: () => number): (asking: boolean, started: boolean, amount: number) => number | undefined {
  let since: number | null = null
  let most = -Infinity
  let wasStarted = false
  return (asking, started, amount) => {
    if (!asking) {
      since = null
      return undefined
    }
    if (since === null || amount > most || started !== wasStarted) since = now()
    most = Math.max(most, amount)
    wasStarted = started
    if (!started) return since + NO_START_MS
    return now() - since >= SHOW_STALL_MS ? since + NO_PROGRESS_MS : undefined
  }
}

/** Where the fetched files ended up, before naming/moving. An audiobook's item comes back once per file, in listening order. */
export interface FetchedFile {
  itemId: number
  path: string
}

/**
 * `retryAfterMs` set = the service asked us to slow down (YouTube Music: "try again later"): the
 * queue shows the row as Waiting and starts it again after that long instead of failing it.
 */
export class MethodFailure extends Error {
  constructor(
    readonly code: FailureCode,
    message: string,
    readonly retryAfterMs?: number
  ) {
    super(message)
    this.name = 'MethodFailure'
  }
}

/**
 * Thrown by DownloadJob.checkHead when a hand-picked copy has broken timestamps and the person must choose first.
 * Methods let it through unchanged (like an abort): keep partial data, the row waits paused on the question.
 */
export class CopyQuestion extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'CopyQuestion'
  }
}

/**
 * Thrown by the Z-Library method when the site gives no more books today. The queue asks for a login when nobody is
 * logged in and the person did not say "Don't ask again"; otherwise it moves to the next copy, and with none left
 * waits (busyLater) until `retryAfterMs`.
 */
export class DailyLimit extends Error {
  constructor(
    readonly loggedIn: boolean,
    readonly retryAfterMs: number
  ) {
    super('Z-Library gives no more books today')
    this.name = 'DailyLimit'
  }
}

/** A fetched file after the queue placed it at its final name. */
export interface PlacedFile {
  itemId: number
  /** Path fetch() returned. */
  from: string
  /** Final absolute path. */
  to: string
  /** True when the original stayed where it was (copied: it lives in the hidden seeding folder). */
  kept: boolean
}

export interface DownloadMethod {
  kind: DownloadMethodKind
  /**
   * Fetches every item. Resolves with the files; rejects with MethodFailure. Aborting the signal
   * means pause or cancel: stop quickly, keep partial data for a later start with methodState.
   */
  fetch(job: DownloadJob, report: (p: MethodProgress) => void, signal: AbortSignal): Promise<FetchedFile[]>
  /** Cancel: drop partial data and any remote copy (debrid torrent, librqbit torrent). */
  discard(job: DownloadJob): Promise<void>
  /**
   * Optional. Called once per run after the fetched files were placed (renamed into their media
   * folders), so a seeding engine can follow them. Errors are logged and never fail the download.
   */
  afterPlaced?(job: DownloadJob, placed: PlacedFile[]): Promise<void>
  /**
   * Optional. Files of the job that already arrived complete before a failure (YouTube Music keeps
   * each song as soon as it is converted), so the queue can keep them when it falls back to another
   * route for the rest. Only files that are still on disk.
   */
  finished?(job: DownloadJob): Promise<FetchedFile[]>
}

/** One file to produce, as grab knows it; becomes a download_items row. */
export interface EnqueueItem {
  kind: JobItem['kind']
  title: string
  fileIndex: number | null
  tmdbId?: number
  season?: number
  episode?: number
  recordingId?: string
  albumId?: string
  /** Books: the catalog id, and the volume of a series (absent for a book on its own). */
  bookId?: string
  volume?: number
  /**
   * Facts the file name needs (SPEC File naming). `title` is the movie, episode or song title.
   * movie: year. episode: showTitle, showYear. song: artist, album, year (album year, may be
   * missing), trackNumber (may be missing). book: bookKind, authors (may be empty), series (required with a volume),
   * bookTitles (every name, for finding the file), year (may be missing). The queue rejects an item missing a required one.
   */
  year?: number
  showTitle?: string
  showYear?: number
  artist?: string
  album?: string
  trackNumber?: number
  bookKind?: BookKind
  authors?: string[]
  series?: string
  bookTitles?: string[]
  /** The book read aloud. */
  audio?: true
  /** Set by the queue once an audiobook turned out to be several files: which of them this item is, from 1, and how many there are. */
  part?: number
  parts?: number
}

/** What grab hands to the queue. */
export interface EnqueueRequest {
  title: string
  media: MediaKind
  target: GrabTarget
  method: DownloadMethodKind
  release: ChosenRelease
  items: EnqueueItem[]
  /** What the user pressed Download on, when finer than `target` (a season Auto queues one row per episode). Default: `target`. */
  asked?: GrabTarget
  /** The poster or cover of what the user picked (`babi-img://` address), shown on the row. Default: none. */
  artwork?: string | null
  /**
   * Auto only: the next copies it would take for the same items, best first. When the chosen copy fails with
   * noSource before any of its own files arrived (no sharers, the service refused it, no file for an episode),
   * the queue moves to the next one instead of failing the row. Books may mix Z-Library copies and torrents: the row
   * then changes download method with its copy, and leaves a Z-Library copy for any failure of its own. Default: none.
   */
  fallbacks?: ChosenRelease[]
  /**
   * Picked by hand in the Interactive list: `fallbacks` are never used for a missing source, only after the person
   * answers "Use another copy" to a copy with broken timestamps. Default: false (Auto).
   */
  handPicked?: boolean
  /** Films and series: the spoken language of the title (ISO 639-1, from TMDB), to tell which tracks of the file are extra. Default: unknown. */
  originalLanguage?: string | null
  /**
   * Films and series: the spoken and subtitle languages asked for (shared/tracks resolveLanguageRequest), kept on the
   * row to decide which tracks of the finished file are extra. Default: none stored, the saved settings apply.
   */
  languages?: LanguageRequest
}

/** A YouTube Music row that failed, as the torrent fallback needs it (SPEC "Music — when YouTube Music fails"). */
export interface MusicFallbackRequest {
  /** The row's title, for the log. */
  title: string
  /** The song or album the row is for. */
  target: GrabTarget
  /** Recording ids of the songs YouTube Music did not deliver. */
  recordingIds: string[]
}

/**
 * The copy to take instead, or why there is none: `noCopy` = no torrent site had a good one; `needsVpn` = the
 * copy is a direct torrent and no VPN is on, which Auto never starts without the person agreeing.
 */
export type MusicFallbackAnswer =
  | { found: true; method: DownloadMethodKind; release: ChosenRelease; fallbacks: ChosenRelease[] }
  | { found: false; reason: 'noCopy' | 'needsVpn' }

export type MusicFallback = (request: MusicFallbackRequest) => Promise<MusicFallbackAnswer>

export interface DownloadsService {
  list(): DownloadRow[]
  /** True while a row is being fetched or finished, language step included: closing the app now would interrupt it. */
  running(): boolean
  enqueue(request: EnqueueRequest): number
  /** True when the same target (or the same thing the user asked for) is already waiting or downloading ("already on its way"). */
  isQueued(target: GrabTarget): boolean
  pause(id: number): void
  resume(id: number): void
  cancel(id: number): Promise<void>
  retry(id: number): void
  clear(id: number): void
  clearFinished(): void
  /** What Open folder shows selected in the file manager: the first file placed right in the finished row's folder (while it is still there), else that folder. */
  revealPathOf(id: number): Promise<string>
  /** Release names of everything downloaded before (history), for the Downloaded mark in rank(). */
  downloadedNames(): ReadonlySet<string>
  /** The first file of a finished row that holds extra languages, with the default ticks; null when none is left (SPEC › Keeping only some languages). */
  tracks(id: number): Promise<TrackChoice | null>
  /** Rewrites that file (and, asked, the row's other files with the very same tracks) keeping only those tracks. */
  keepTracks(request: { id: number; itemId: number; keep: number[]; sameForOthers: boolean }): Promise<KeepTracksResult>
  /** "Keep the file as it is": that file (and, asked, the row's others with the very same tracks) is left alone. */
  keepAllTracks(request: { id: number; itemId: number; sameForOthers: boolean }): Promise<void>
  /**
   * A row waiting for its language choice: "Ask me later" (`later`) closes the window until 30 minutes from now (or
   * the next start); "Choose languages" opens it now.
   */
  askTracks(id: number, later: boolean): void
  /**
   * The answer to a hand-picked copy with broken timestamps (DownloadRow.brokenCopy): `switch` drops it for the next
   * copy and lets the row move on by itself from then on; `keep` downloads it in full and fixes the picture.
   */
  answerCopy(id: number, answer: 'switch' | 'keep'): void
  /** The answer to Z-Library's daily limit, for every row paused on it (DownloadRow.loginAsked). */
  answerLogin(answer: ZlibraryLimitAnswer): void
  /** Films and episodes downloaded before, not looked at yet, worth tidying (the one-time library window). */
  tracksLibrary(): Promise<LibraryFile[]>
  /** Tidies the listed files with the default ticks; the library's other files are left as they are. Resolves when done. */
  tidyLibrary(itemIds: number[]): Promise<LibraryProgress>
  /** Starts the queue and replays pending moves (called once at startup). */
  start(): void
}
