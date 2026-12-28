// Internal shapes shared by the grab modules.
import type { AudioLanguage, ClosestPlan, ConfirmCopy, GrabFormat, NearMiss, OutsideLimits, OutsidePlan, ReleaseRow, Settings, VersionFound } from '@shared/types'
import type { BooksService } from '../books/types'
import type { DownloadsService } from '../downloads'
import type { EnqueueRequest } from '../downloads/types'
import type { IndexersService, RawRelease } from '../indexers'
import type { MusicCatalog } from '../music-catalog'
import type { MusicFetcher } from '../music-fetch'
import type { parseTitle, rank } from '../releases'
import type { TmdbService } from '../tmdb'
import type { VpnGuard } from '../vpn'
import type { ZlibraryService } from '../zlibrary/types'
import type { Swarms } from './swarms'

export interface GrabDeps {
  tmdb: TmdbService
  indexers: IndexersService
  music: MusicCatalog
  musicFetch: MusicFetcher
  downloads: DownloadsService
  vpn: VpnGuard
  books: BooksService
  zlibrary: ZlibraryService
  /** Real sharer counts; without it the sites' numbers stand. */
  swarms?: Swarms
}

/** Test seams: the clock, id source and the releases functions. Production passes none. */
export interface GrabOptions {
  now?: () => number
  newId?: () => string
  rank?: typeof rank
  parseTitle?: typeof parseTitle
}

/** Everything the per-kind builders need. */
export interface Kit {
  services: GrabDeps
  settings(): Settings
  now(): number
  newId(): string
  rank: typeof rank
  parseTitle: typeof parseTitle
}

/** One row of a list together with what to enqueue if the user takes it. */
export interface Candidate {
  row: ReleaseRow
  request: EnqueueRequest
  /** The torrent behind the row; null for YouTube Music and Z-Library rows. */
  raw: RawRelease | null
  /** Its name states no format (video: guessed or unknown; music: guessed); Auto takes it as the best only after the person agrees or (video) has said to remember. */
  askFirst: boolean
  /** Video: it passes every hard limit, so Auto may take it (asking first when `askFirst`). */
  ok: boolean
  /** Video: it would pass every hard limit but for these must-have spoken languages; Auto leaves it, and may offer it as a closest copy. Wider than `row.missingMust`, which holds only what the copy is known to lack. */
  missing: string[]
  /** Video: the score it earned in its ranking (see releases/score.ts); higher is better. */
  score: number
  /** TV: what one episode of it weighs; absent or null when it cannot be told. */
  episodeBytes?: number | null
  /** Video: it fails only the resolution and size limits; Auto may offer it when no copy passes (see Ranked.outside). */
  outside?: { limits: OutsideLimits; score: number }
}

/** What Auto does with an unsure best copy, once answered (in the window) or remembered (Settings): see `unsure.ts`. */
export type AutoFormat = GrabFormat

/** The pick Auto would make is an unsure copy and nobody has answered: the two copies to put side by side. */
export interface AutoAsk {
  unsure: ConfirmCopy
  /** The best copy whose name states its format; null when there is none. */
  confirmed: ConfirmCopy | null
  /** Season or show runs: how many other copies in the plan are in the same case. */
  more: number
}

/** What one Auto run decided. `ask` is set only when the best copy is unsure and there is no answer: nothing is queued then. */
export interface AutoResult {
  requests: EnqueueRequest[]
  ask: AutoAsk | null
  /** Nothing queued, but one copy with the wanted sound comes close: what to offer the person (a movie or one episode, attended runs only). */
  offer?: NearMissOffer
  /** Nothing queued because every copy that would do lacks a must-have spoken language: the closest ones, best first (attended runs only). */
  closest?: ClosestOffer[]
  /** Nothing queued because every copy misses the resolution or size limits: the best of them (attended runs only). */
  outside?: OutsideOffer
  /** Nothing queued: the copy Auto would take says it carries other subtitles than the ones wanted, and no comparable copy has them. */
  lacking?: SubtitlesOffer
  /** Video, when no version was chosen: the versions among the copies Auto may take (see versions.ts). Two or more = the person is asked first. */
  versions?: VersionFound[]
}

/** A near miss to put to the person: the copy, what it misses on, and what to queue on their yes. */
export interface NearMissOffer {
  copy: ConfirmCopy
  nearMiss: NearMiss
  request: EnqueueRequest
}

/** A copy (for a season or a show it may take several: a plan) that lacks must-have spoken languages, and what to queue if the person takes it. `left`: how many wanted episodes the copy does not hold. */
export type ClosestOffer = { requests: EnqueueRequest[] } & ({ copy: ConfirmCopy; missing: string[]; left: number } | { plan: ClosestPlan })

/** The best copy outside the resolution and size limits (for a season or a show it may take several: a plan), and what to queue on the person's yes. */
export type OutsideOffer = { requests: EnqueueRequest[] } & ({ copy: ConfirmCopy; limits: OutsideLimits; left: number } | { plan: OutsidePlan })

/** The copy Auto would take, the wanted subtitles it lacks, and what to queue if the person takes it anyway. */
export interface SubtitlesOffer {
  copy: ConfirmCopy
  missing: AudioLanguage[]
  request: EnqueueRequest
}

export interface Ranking {
  /** Best first. */
  candidates: Candidate[]
  bestId: string | null
  /** The best confirmed copy: `bestId`, unless that copy is unsure (`askFirst`), then the best one whose name states the format; null when there is none. */
  safeId: string | null
  /** No copy Auto may take: the closest one with the wanted sound and what it misses on (see RankResult.nearMiss). */
  nearMiss: { id: string; nearMiss: NearMiss } | null
  /** TV: episodes that exist per season, so a list can say what one episode of a pack weighs. */
  seasonEpisodes?: Readonly<Record<number, number>>
}
