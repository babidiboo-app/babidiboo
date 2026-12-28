import type { FilmVersion, GrabTarget, LanguageRequest, ListWants, NearMiss, OutsideLimits, ReleaseRow, Settings } from '@shared/types'
import type { RawRelease } from '../indexers'

export type AudioFormat = 'mp3' | 'aac' | 'flac' | 'alac' | 'wav' | 'ape' | 'other'

/** Field names follow parse-torrent-title where it has one; the rest is read from the same name. */
export interface ParsedTitle {
  title: string
  year?: number
  /** Normalised: "480p" (anything at or under 576), "720p", "1080p", "2160p". Absent when the name says nothing. */
  resolution?: string
  source?: string
  /** parse-torrent-title's codec word: "h264", "x264", "h265", "x265", "xvid" … */
  codec?: string
  audio?: string
  /** "HDR", "DV". */
  hdr?: string[]
  /** ISO 639-1 audio languages the name gives; MULTi = ["fr","en"]. Absent when the name says nothing (never assumed English). */
  languages?: string[]
  /** Languages the name spells out as spoken (FRENCH, GERMAN, ENG …); absent when it names none. Unlike `languages`, MULTi alone adds none. */
  audioLanguages?: string[]
  /** MULTi / DUAL: several sound tracks, the original and usually a dub. */
  multiAudio?: boolean
  /** The several tracks were named "Dual Audio" (English and anime scenes), not MULTi: the dub is most likely English. */
  dualAudio?: boolean
  /** VOSTFR and friends: the original sound with subtitles added. */
  originalAudio?: boolean
  seasons?: number[]
  /** Every episode the name lists (`S02E01E02`, `S02E01-E03` give all of them). */
  episodes?: number[]
  /** "Complete" series / collection wording. */
  complete?: boolean
  remux?: boolean
  /** ISO, BDMV, BD50, DVD9 …: a whole disc as it is, which holds no file per film or episode. */
  discImage?: boolean
  /** The cut the name states (Extended, Director's Cut…); absent = the standard one (theatrical, or not said). */
  version?: FilmVersion
  group?: string
  container?: string
  /** Music names only. */
  audioFormat?: AudioFormat
  /** Music names only, kbps; V0 reads as 320 (SPEC: V0 counts as MP3 320). */
  bitrateKbps?: number
}

export interface RankInput {
  target: GrabTarget
  releases: RawRelease[]
  settings: Settings
  /**
   * For size-per-minute limits; null when unknown (no size filter). Movie runtime for movies, the
   * show's usual episode runtime for TV targets. Music has no size limits (see `musicSeconds`).
   */
  runtimeMinutes: number | null
  /** Music: how long the music in the copy of this name lasts, to work out a format the name does not state; null = cannot tell. */
  musicSeconds?: (title: string) => number | null
  /** TMDB's original language (ISO 639-1) of the movie or show, for "Original version" audio; null/absent = unknown. */
  originalLanguage?: string | null
  /** Raw names downloaded before, for the Downloaded mark. */
  downloadedNames: ReadonlySet<string>
  /**
   * TV only: season number → episodes that exist in it. Lets a season pack's size be divided by its
   * episode count. Without it a pack's size cannot be judged, so Auto skips packs.
   */
  seasonEpisodes?: Readonly<Record<number, number>>
  /**
   * TV only: season number → episode number → its minutes, where TMDB gives them. A copy's size is judged
   * against the episodes it holds; `runtimeMinutes` stands in when none of them has a length.
   */
  episodeMinutes?: Readonly<Record<number, Readonly<Record<number, number>>>>
  /** Movies: the film's years, for the year part of the score (score.ts yearFit); absent = the year is not weighed. */
  years?: FilmYears
  /** Video: the languages asked for this search (Auto's question); absent = the saved ones (`settings.languages`). */
  languages?: LanguageRequest
  /** Video, Auto once the person chose a version (needsVersion): copies of every other cut are left out. */
  version?: FilmVersion
  /** Video, Interactive filters: rank for these in place of the asked resolution and spoken languages (null fields = the asked ones). */
  wants?: ListWants
}

/** A film's years as TMDB has them: `main` its release year, `known` every other year it came out somewhere (premiere, cinema, digital). */
export interface FilmYears {
  main: number
  known: readonly number[]
}

export interface Ranked {
  release: RawRelease
  parsed: ParsedTitle
  row: ReleaseRow
  /** The score this copy earned (video only; see score.ts). Higher is better. */
  score: number
  /** The name states no format (video: guessed or unknown; music: guessed), so taking this copy as Auto's pick needs the person's say (SPEC › When the format is unsure). */
  askFirst: boolean
  /** It passes every hard limit, so Auto may take it (asking first when `askFirst`). */
  ok: boolean
  /** It passes every hard limit but these must-have spoken languages, which it lacks or most likely lacks, so Auto leaves it (SPEC › What a copy speaks). Empty otherwise. */
  missing: string[]
  /** TV: what one episode of it weighs; null for the rest, or when it cannot be told. */
  episodeBytes: number | null
  /**
   * Video: it fails only the resolution and size limits (and maybe states no format), so Auto may offer it, never
   * take it by itself, when no copy passes. `score` puts such copies in order: further from the wanted resolution
   * costs more.
   */
  outside?: { limits: OutsideLimits; score: number }
}

export interface RankResult {
  /** Best first. Risky rows included, flagged. */
  rows: Ranked[]
  /** The row Auto takes, or null for "No good match". */
  best: Ranked | null
  /**
   * The best confirmed row (its name states the format): `best` itself unless that one is unsure (`best.askFirst`),
   * then the best copy whose format is stated; null when there is none.
   */
  safe: Ranked | null
  /**
   * When `best` is null: the languages spoken by the copies refused on language alone (each would pass every
   * other limit), so "No good match" can say "only found copies in English". Empty otherwise.
   */
  wrongLanguages: string[]
  /**
   * When `best` is null: the closest copy with the wanted sound (one of `rows`) and what it misses on, so Auto can
   * offer it instead of a plain "No good match" (SPEC › Quality for Auto › When nothing fits). Null otherwise.
   */
  nearMiss: { row: Ranked; nearMiss: NearMiss } | null
}
