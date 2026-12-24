// Rows of the Downloads tab. Owned by the downloads queue (src/main/services/downloads).
import type { GrabTarget } from './releases'
import type { LanguageRequest } from './settings'
import type { KeepTracksFailure } from './tracks'

/**
 * The language step of a finished film or episode (SPEC › Downloads tab, › Keeping only some languages). While it
 * is open the row is not Complete: its files are in place and playable, the bar stands at 90 %.
 *  - checking: the files' tracks are being read.
 *  - offer: a file holds languages beyond the ones asked for, or tracks without a clear name: the row waits for the
 *    person ("Downloaded, waiting for you"). It never decides on its own.
 *  - working: the file is being rewritten (`progress` 0–1): the bar goes from 90 to 100 %.
 * `failure` is set after an attempt that left the file as it was.
 */
export interface ExtraLanguages {
  state: 'checking' | 'offer' | 'working'
  progress: number
  failure: KeepTracksFailure | null
  /** 'offer' after "Ask me later": epoch ms when the window opens again by itself. Null: it asks now. */
  askAt: number | null
  /** Languages (two-letter codes) the file asked about holds beyond the request, spoken and subtitles together, which unticked would go. */
  drops: string[]
  /** The kept tracks get clear names. */
  renames: boolean
}

export type MediaKind = 'movie' | 'tv' | 'music' | 'book'
export type DownloadMethodKind = 'torrent' | 'debrid' | 'ytmusic' | 'zlibrary'
export type DebridServiceId = 'realdebrid' | 'alldebrid'

/** The one state word a row shows. A user-paused row is 'paused', never 'waiting' (SPEC L181). */
export type DownloadState = 'downloading' | 'waiting' | 'paused' | 'done' | 'failed'

/**
 * What a row is doing right now, finer than `state`. Set while a row is 'downloading' (the whole run,
 * from the first search to the last move), and on a 'waiting' row only for `busyLater`. Each word is
 * a plain sentence in the downloads namespace; none says how the file is fetched.
 *  - searching: finding the copy (the matching song on YouTube Music).
 *  - resolving: getting the link (debrid unrestrict, YouTube extraction, the torrent file from its site).
 *  - connecting: nothing flows yet (sharers not found, the service has not started).
 *  - downloading: bytes reach this computer. Only reported once they do.
 *  - toService: the debrid service is fetching the copy to its own servers (0–50 % of the bar).
 *  - preparing: checking, converting or tagging the file.
 *  - moving: placing the file in the library.
 *  - busyLater: the service asked us to slow down; the row starts again by itself.
 *  - checking: only the start of the copy's first video file is fetched, to check its timestamps before the rest.
 *  - fixing: a placed video file with broken timestamps is re-encoded (90–100 % of the bar).
 */
export type DownloadStage =
  | 'searching'
  | 'resolving'
  | 'connecting'
  | 'downloading'
  | 'toService'
  | 'preparing'
  | 'moving'
  | 'busyLater'
  | 'checking'
  | 'fixing'

/** One file a row produces, as much of it as a screen needs to tell which button the row belongs to. */
export type DownloadItemRef =
  | { kind: 'movie'; tmdbId: number }
  | { kind: 'episode'; tmdbId: number; season: number; episode: number }
  | { kind: 'song'; recordingId: string }
  /** `volume` null = a book on its own. */
  | { kind: 'book'; bookId: string; volume: number | null }

/** Why a row failed; each maps to a sentence in the downloads namespace. */
export type FailureCode =
  | 'subscriptionEnded'
  | 'noSource'
  | 'diskFull'
  | 'network'
  /** No private DNS server answered, so the service's name could not be looked up (the connection itself may be fine). */
  | 'privateDns'
  | 'serviceRefused'
  | 'notFoundOnDisk'
  /** The app's own audio converter (the shipped ffmpeg) is not there: only reinstalling brings it back. */
  | 'converterMissing'
  /** YouTube Music could not give the music and the torrent fallback found no copy either. */
  | 'noOtherCopy'
  /** YouTube Music could not give the music; the copy found instead is a direct torrent and no VPN is on. */
  | 'fallbackNeedsVpn'
  /** The copy's video timestamps are broken (it would stutter); the queue tries the next copy. */
  | 'brokenTimestamps'
  /** Z-Library gives no more books today and no other copy was found. */
  | 'dailyLimit'
  | 'unknown'

export interface DownloadRow {
  id: number
  /** "Dune: Part Two (2024)", "The Bear — Season 3", "Linkin Park — Meteora". */
  title: string
  media: MediaKind
  /** `babi-img://` poster (movie, show) or album cover, served from the picture cache; null when there is none or the row predates it. */
  artwork: string | null
  state: DownloadState
  /**
   * 0–1 of the whole row. For uncached debrid the fetch is 0–0.5 on the service, 0.5–1 to the computer. Films and
   * series: fetching the files fills 0–0.9 and the language step the rest, so 1 only once that step is over.
   * 0 = nothing measured yet: show no percentage.
   */
  progress: number
  /** What the row is doing right now; null when it is not working (paused, done, failed, waiting in line). */
  stage: DownloadStage | null
  /** Bytes per second while bytes flow, when the route can tell; never stored. */
  speed: number | null
  /** Seconds left at that speed, when known; never stored. */
  eta: number | null
  /** Epoch ms when this copy is dropped because nothing has started (no sharers); null once bytes flow. Never stored. */
  giveUpAt: number | null
  /** Auto kept another copy to try if this one never starts. */
  nextCopy: boolean
  /** What the user pressed Download on. Screens match their buttons against it. */
  target: GrabTarget
  /** Every file the row produces. */
  items: DownloadItemRef[]
  /** Set when method is debrid, to name the service in texts. */
  service: DebridServiceId | null
  failure: FailureCode | null
  /** Folder to open with "Open folder" once done. */
  destPath: string | null
  createdAt: string
  finishedAt: string | null
  /** Set on a finished film or episode while its language step is open (not Complete yet); null otherwise. */
  extraLanguages: ExtraLanguages | null
  /**
   * Films and series: the spoken and subtitle languages this download was asked for, with 'original' already put as
   * the title's language when known. Null for music and for rows from before it was stored.
   */
  languages: LanguageRequest | null
  /**
   * A copy picked by hand turned out to have broken timestamps and other copies exist: the row is paused on the
   * question "Use another copy" / "Keep it and fix it" (SPEC › Copies with broken timestamps).
   */
  brokenCopy: boolean
  /** Z-Library's downloads are used up for today: the row is paused on the question "Log in" / "Not now" / "Don't ask again" (SPEC › Books). */
  loginAsked: boolean
  /** 'failed': a file with broken timestamps could not be re-encoded and was left unchanged. Null otherwise. */
  pictureFix: 'failed' | null
}
