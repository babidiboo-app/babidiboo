// The tracks inside a downloaded video file, and the choice of which ones to keep (SPEC › Keeping only some
// languages). Read by main with the shipped ffmpeg; shown by the Downloads tab.
import type { LanguageRequest } from './settings'

export type TrackKind = 'video' | 'audio' | 'subtitle' | 'attachment' | 'data'

export interface MediaTrack {
  /** Its number in the file (ffmpeg's stream index). */
  index: number
  kind: TrackKind
  /** Two-letter code ("ja") when the file names a known language, the file's own code when it is not one we know, null when the file does not say. */
  language: string | null
  /** ffmpeg's codec name ("h264", "aac", "subrip" …). */
  codec: string
  /** The track's own name in the file ("Commentary", "Signs & Songs"), when it has one. */
  title: string | null
  /** Sound only: the channel layout ffmpeg names ("stereo", "5.1(side)"); null for other tracks or when not said. */
  channels: string | null
  default: boolean
  forced: boolean
  /** The file does not say this track's language; it was found from what the release says it speaks. */
  inferred?: boolean
}

/** One file of a finished download that holds more languages than the person wants or unclear track names, with the tracks ticked by default. */
export interface TrackChoice {
  downloadId: number
  itemId: number
  /** What is ready, for the window's title: "Dune: Part Two (2024)", "South Park S01E01". */
  title: string
  /** What this download was asked for, 'original' put as the title's language when known: the ticks start from it. */
  asked: LanguageRequest
  /**
   * The title's own language ("ja"), normalised, when TMDB gave one; null when unknown. Names "Original language" in
   * `asked` when the app has no audio choice for it (a Japanese film asked for in its original language).
   */
  original: string | null
  /** The file's name, without its folder. */
  fileName: string
  sizeBytes: number
  /** Every track in the file, in file order. Video tracks are always kept. */
  tracks: MediaTrack[]
  /** Audio and subtitle tracks ticked by default (their `index`). */
  keep: number[]
  /** Other files of the same download with the very same tracks, which the same choice can be applied to. */
  sameIn: number
  /** The file is still being shared with other people (direct torrent): keeping only some tracks stops sharing it. */
  sharing: boolean
  /** The drive does not have the room the rewrite needs right now (about the file's size). */
  lowSpace: boolean
  /** Nothing would be dropped by default, but the tracks get clear names: confirming with every track ticked is allowed. */
  renames: boolean
  /** The clear name each audio and subtitle track gets (by `index`); absent for a track whose language is unknown. */
  names: Record<number, string>
}

/** A film or episode downloaded before, worth tidying (the one-time library window). */
export interface LibraryFile {
  itemId: number
  /** The file's name, without its folder. */
  fileName: string
  /** Languages (two-letter codes) of the spoken tracks the default ticks would remove. */
  dropsAudio: string[]
  /** Languages of the subtitles the default ticks would remove; null for subtitles that do not say. */
  dropsSubtitles: (string | null)[]
  /** The tracks get clear names. */
  renames: boolean
}

/** How tidying the library goes (the tracks.libraryProgress event). */
export interface LibraryProgress {
  done: number
  total: number
  /** Files left unchanged because rewriting them failed (no room, gone, unreadable). */
  failed: number
}

/** Why keeping the ticked tracks did not happen; the file is left exactly as it was. */
export type KeepTracksFailure =
  /** Not enough free room on the drive for the rewritten copy. */
  | 'noRoom'
  /** The file is not where the download put it any more. */
  | 'notFound'
  /** The file's tracks are not the ones shown (it changed meanwhile): open the list again. */
  | 'changed'
  /** The app's converter is missing (broken install). */
  | 'converterMissing'
  /** The rewrite or its check failed. */
  | 'failed'

export type KeepTracksResult = { ok: true } | { ok: false; reason: KeepTracksFailure }
