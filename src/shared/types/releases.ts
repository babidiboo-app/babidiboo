// What the user asks for (GrabTarget), the copies found for it (ReleaseRow), and what Auto did
// (GrabOutcome). Built by the grab service (src/main/services/grab) from indexer results ranked
// by the ranking service.
import type { BookLanguage } from './books'
import type { DownloadMethodKind } from './downloads'
import type { AudioLanguage, LanguageRequest, Resolution, SpokenLanguage } from './settings'

/**
 * Why a copy whose name and page state no spoken language most likely speaks one (releases/languageGuess):
 * 'original' = most copies keep the title's own sound without saying so; 'site' = the site is written in that
 * language; 'multi' = the name says MULTi (several sound tracks) without naming them; 'dual' = it says Dual Audio
 * instead, the English and anime scenes' word, whose second track is mostly English.
 */
export type LanguageGuessReason = 'original' | 'site' | 'multi' | 'dual'

/** One language a copy that states none probably speaks: `chance` 0–1, each language on its own (a copy may have several). */
export interface LanguageGuess {
  /** ISO 639-1. */
  lang: string
  chance: number
  reasons: LanguageGuessReason[]
}

/** One thing the user pressed Auto or Interactive on. */
export type GrabTarget =
  | { kind: 'movie'; tmdbId: number }
  | { kind: 'show'; tmdbId: number }
  | { kind: 'season'; tmdbId: number; season: number }
  | { kind: 'episode'; tmdbId: number; season: number; episode: number }
  /** albumId = the album the song should come from (album picker answer, or the only album). */
  | { kind: 'song'; recordingId: string; albumId: string }
  | { kind: 'album'; albumId: string }
  /**
   * A song the music catalog does not list, found on YouTube Music by its names (an imported line):
   * fetched from that video only, tagged with these names. `album`/`durationSeconds` as YouTube Music shows them.
   */
  | { kind: 'ytmSong'; videoId: string; title: string; artist: string; album: string | null; durationSeconds: number | null }
  /**
   * A book on its own, one volume of a series, or the whole series. `language` is the one it is wanted in, asked
   * before every download: a button has none yet (it stands for the book in any language), a search always has one.
   * `audio` = the book read aloud, asked in the same window; text books on their own only.
   */
  | { kind: 'book'; bookId: string; language?: BookLanguage; audio?: true }
  | { kind: 'bookVolume'; bookId: string; volume: number; language?: BookLanguage }
  | { kind: 'bookSeries'; bookId: string; language?: BookLanguage }

/** Seeder bands (SPEC L250-256): 100+, 20–99, 5–19, under 5. */
export type Trust = 'veryPopular' | 'popular' | 'few' | 'risky'

/**
 * Which cut of a film or episode a copy is, from its name (SPEC › Quality for Auto › When several versions exist).
 * 'standard' = the theatrical cut, said so or not said at all. Listed in the order the version question shows them.
 */
export const FILM_VERSIONS = ['standard', 'directorsCut', 'extended', 'uncut', 'unrated', 'imax', 'openMatte', 'criterion', 'remastered'] as const
export type FilmVersion = (typeof FILM_VERSIONS)[number]

/** One version Auto found among the copies it may take: how many there are, and the best quality among them. */
export interface VersionFound {
  version: FilmVersion
  copies: number
  /** The best of those copies' `qualityLabel` ("4K HDR", "1080p"). */
  quality: string
}

/** The format we work out for a music copy whose name states none, from its size and length; `lossy` = MP3 or AAC under 320 kbps. */
export type MusicGuess = 'mp3_320' | 'lossy' | 'flac'

export interface ReleaseRow {
  /** Opaque id, valid for grab.pick while the list is cached in main (at least 30 minutes). */
  id: string
  media: 'video' | 'music' | 'book'
  source: 'torrent' | 'youtubeMusic' | 'zlibrary'
  /** "1080p", "4K HDR", "720p", "MP3 320", "FLAC (lossless)", "EPUB". Plain words; the video format sits in `codec`. Empty for music whose name states no format. */
  qualityLabel: string
  /** Video format the release name states, shown beside the resolution: "1080p (HEVC)". null = it does not say, or music. */
  codec: 'hevc' | 'h264' | 'av1' | null
  /**
   * Our guess at the format when the name states none, from the size against the runtime. Shown as
   * "1080p (HEVC?)"; never set when `codec` is. `confidence` only changes how loudly the row says it.
   */
  guessedCodec: { codec: 'hevc' | 'h264'; confidence: 'high' | 'medium' } | null
  /** Music whose name states no format (`qualityLabel` empty): our guess, shown as "(MP3 320?)". Absent when we cannot tell. */
  guessedMusic?: MusicGuess
  /** 0–5 for the quality pips. */
  qualityPips: number
  /** HEVC copy: the row says "same video quality, less space". */
  smallerFile: boolean
  /** FLAC row when lossless is not allowed: it says it becomes MP3 320. */
  becomesMp3: boolean
  sizeBytes: number | null
  /**
   * Video: ISO 639-1 codes of the spoken languages the name (or the copy's page) states ("en", "fr"); MULTi = ["fr","en"].
   * Books: the language the copy is written in. null = not stated (see `languageGuess`), and for music.
   */
  languages: string[] | null
  /** Video, `languages` null: what it most likely speaks, likeliest first; empty when nothing hints at it. null otherwise. */
  languageGuess: LanguageGuess[] | null
  /** Video: the resolution the name gives, for the Quality filter; null when it says none, and for music. */
  resolution: Resolution | null
  /**
   * Video: the must-have spoken languages the list is ranked for that this copy is known to lack (ISO 639-1; its
   * name or page states other languages). Auto never takes such a copy; Interactive hides it, with a count. Empty
   * when it has them all, or may have them (a copy that states nothing is never counted as lacking one).
   */
  missingMust: string[]
  /** null on YouTube Music and Z-Library rows. */
  trust: Trust | null
  /** 0–3 for the trust pips. */
  trustPips: number
  /** Auto's pick: "Best match" stamp, always first (`ReleaseList.bestId`). */
  best: boolean
  /** This exact release was downloaded before (SPEC L143). */
  downloaded: boolean
  /** Raw release name for the Details arrow ("File name: …"). */
  rawName: string
  /** Site name for the Details arrow ("Found on: …"). */
  site: string
  /** Video: which cut the name says it is ('standard' when it says none); null for music. */
  version: FilmVersion | null
  /** TV lists only: how the copy relates to what was asked (SPEC › Interactive list — plain rows). */
  fit?: RowFit
  /** Z-Library copies only: which printing it is, as the site states it. */
  printing?: { publisher: string | null; year: number | null; edition: string | null; pages: number | null; coverUrl: string | null }
}

/**
 * An exact fit is the kind of copy asked for: an episode's own copy for an episode, a pack of just that season for a
 * season, a pack of several seasons or the whole show for a show. The others (a pack that holds the episode, single
 * episodes of the season…) are in the same list, ranked with the rest, and say what they bring.
 */
export interface RowFit {
  exact: boolean
  holds: 'episode' | 'seasonPack' | 'biggerPack'
  /** The seasons and episodes its name gives (none for a complete-series pack). */
  seasons: number[]
  episodes: number[]
  /**
   * Episode list, a pack that holds the episode: about what that one episode weighs (the pack's size shared out over
   * its episodes), since only it is downloaded. null when the pack's size or its episode count is unknown, and otherwise.
   */
  episodeBytes: number | null
}

export interface ReleaseList {
  target: GrabTarget
  /** "Dune: Part Two", "The Bear — Season 3", "Numb". */
  title: string
  /** Best first, then the rest in rank order. Risky rows included (flagged). */
  rows: ReleaseRow[]
  /** The best of every row (TV lists mix every kind of copy); null when none is good enough. */
  bestId: string | null
  /**
   * Sites left out of this search because their "I am human" check window was on screen: they
   * join the list (releases.join) once the person passes it. Names as the check event gives them.
   */
  waiting: string[]
  /** Every site this list asked (names as the sites are shown), so the screen can say "3 of 5 sites answered". */
  sites: string[]
  /** Video lists: what the filter bar starts from and what these rows are ranked for; null for music (no filters). */
  filters: ListFilters | null
}

/**
 * One look at a list (SPEC › Interactive list — filters): the quality and the spoken languages. Ranking a list for
 * wants scores it exactly like Auto with these in place of the asked ones; null = Any (nothing hidden for it, and the
 * asked choice still decides the order and the Best match).
 */
export interface ListWants {
  resolution: Resolution | null
  /** The spoken languages, must-have or nice to have ('original' = the language it was made in). */
  spoken: SpokenLanguage[] | null
}

export interface ListFilters {
  /** The saved settings for this kind of media: where the bar starts and what "Back to my defaults" returns to. */
  defaults: ListWants
  /** What these rows are ranked for (Best match and order); the defaults until the person changes a filter. */
  wants: ListWants
  /** The language the film or show was made in (ISO 639-1); null when TMDB does not say. */
  originalLanguage: string | null
}

/** The list after one site that waited for its check was searched again and its copies merged in. */
export interface ReleaseJoin {
  list: ReleaseList
  /** How many copies the site added (0 = it has nothing for this). */
  added: number
}

/** Answer the user gave to a prompt returned by a previous grab.auto call. */
export type GrabChoice = 'again' | 'missing' | 'all'

/**
 * Answer to needsConfirm, and what the person asked to remember for video (Settings `quality.unsure`; music asks every time):
 * 'confirmed' = the best copy whose name states its format; 'best' = the best copy, even when its format is unsure.
 */
export type GrabFormat = 'confirmed' | 'best'

/** What the confirmation window shows of one copy: the row's own words, nothing to compute. */
export type ConfirmCopy = Pick<ReleaseRow, 'qualityLabel' | 'sizeBytes' | 'trust' | 'trustPips' | 'codec' | 'guessedCodec' | 'guessedMusic' | 'languages' | 'languageGuess' | 'site'>

/** Several copies that one yes downloads together (a season or a show), told as a whole. */
export interface CopiesPlan {
  /** How many copies: two or more. */
  copies: number
  /** What they would download, for the copies whose size is known. A pack asked for some of its episodes counts their share of it. */
  bytes: number
  /** How many copies do not say their size, so `bytes` leaves them out. */
  unsized: number
  /** What one episode weighs in the lightest and in the heaviest copy; null when a copy does not tell. */
  episodeBytes: { min: number; max: number } | null
  /** How many of the episodes asked for are in none of the copies. */
  left: number
}

/** The copies of a plan that would do but for the must-have spoken languages they lack. */
export interface ClosestPlan extends CopiesPlan {
  /** The quality labels found among the copies, each once. */
  qualities: string[]
  /** How many copies state each set of spoken languages (ISO 639-1), the most common first; null: not stated, last. */
  spoken: { languages: string[] | null; copies: number }[]
  /** The likely language when no copy states any and all of them point to the same one; else null. */
  guess: string | null
  /** The must-have spoken languages (ISO 639-1) and how many copies lack each. */
  missing: { language: string; copies: number }[]
}

/**
 * What would do but for a must-have spoken language: one copy with the languages it lacks (`missing`, ISO 639-1) and
 * how many of the episodes asked for are not in it (`left`, 0 for a film), or for a season or a show that takes
 * several copies, the `plan` that tells of them all. `id`: what to pass to grab.auto as `take`.
 */
export type ClosestCopy = { id: string } & ({ copy: ConfirmCopy; missing: string[]; left: number } | { plan: ClosestPlan })

/**
 * Why a search will probably find nothing (SPEC › Quality for Auto › Before the search): 'many' = three or more
 * must-have spoken languages in one file; 'rare' = a must-have that is neither the title's own language nor the
 * language of any site switched on.
 */
export interface LanguageWarning {
  reason: 'many' | 'rare'
  /** The must-haves that make it unlikely (ISO 639-1): the suggestion makes them nice to have. */
  languages: string[]
  /** The must-haves the suggestion keeps (ISO 639-1). */
  keep: string[]
  /** The same request with `languages` made nice to have. */
  suggestion: LanguageRequest
}

/** What the languages window before Auto starts from (grab.languages). */
export interface AutoLanguages {
  /** Settings › Languages › "Ask before every Auto". false = Auto goes on with `mine` and the window is not shown. */
  ask: boolean
  /** "South Park — Season 2". */
  title: string
  /** ISO 639-1; null when TMDB does not say. */
  originalLanguage: string | null
  /** The saved languages (Settings › Languages). */
  mine: LanguageRequest
  /** The show was last downloaded with other languages than `mine`: those, and from which season (null = the whole show). */
  previous: { languages: LanguageRequest; season: number | null } | null
}

/**
 * Why Auto did not take a copy on its own although it has the sound the person wants (SPEC › Quality for Auto ›
 * When nothing fits). Each part is one plain-words line in the offer.
 */
export interface NearMiss {
  /** The wanted sound language (ISO 639-1); the copy is known to have it. */
  language: string
  /** 1 to 4 people share it: it may be slow. */
  fewSharers: boolean
  /** Bigger than the size Auto allows for this runtime and quality. */
  tooBig: boolean
  /** The other sound languages it has too (ISO 639-1); empty when none. */
  extraLanguages: string[]
}

/** The resolution and size limits a copy misses, when it passes every other rule (SPEC › Quality for Auto › When nothing fits). */
export interface OutsideLimits {
  /** 'other': it states another resolution than `wanted`; 'unstated': it states none; null: it has the wanted one. */
  resolution: 'other' | 'unstated' | null
  /** The resolution the settings ask for. */
  wanted: Resolution
  /** Bigger than the size Auto allows. */
  tooBig: boolean
  /** TV: what one episode of it weighs; null for a film, or when it cannot be told. */
  episodeBytes: number | null
  /** Its name does not say its video format. */
  formatUnstated: boolean
}

/** The copies of a plan outside the resolution and size limits. */
export interface OutsidePlan extends CopiesPlan {
  /** The resolution the settings ask for. */
  wanted: Resolution
  /** How many copies there are of each resolution, the sharpest first; null: not stated, last. */
  pictures: { resolution: string | null; copies: number }[]
  /** How many copies are bigger than the size Auto allows. */
  tooBig: number
  /** How many copies do not say their video format. */
  formatUnstated: number
}

export type GrabPrompt =
  /** Fully downloaded item, single episode or single song: "You already downloaded this — get it again?" */
  | { kind: 'again' }
  /** Partly downloaded show/season/album/book series: "Only the missing N" / "All N again". */
  | { kind: 'partly'; have: number; total: number; unit: 'episodes' | 'songs' | 'volumes' }

export type GrabOutcome =
  | { status: 'queued'; title: string; downloadIds: number[] }
  | { status: 'needsChoice'; title: string; prompt: GrabPrompt }
  /**
   * Video only. The copy Auto ranks first (`unsure`) does not state its video format in its name (we guess it from
   * the size, or cannot), and the setting to remember an answer is "ask". Nothing is queued. Ask, then call grab.auto
   * again with `format`. `confirmed` = the best copy that does state its format (null: there is none, the choice is
   * `unsure` or nothing). For a season or a show `more` counts the other episodes that are in the same case.
   */
  | { status: 'needsConfirm'; title: string; unsure: ConfirmCopy; confirmed: ConfirmCopy | null; more: number }
  /**
   * Video. The copies Auto may take come in several versions (`versions`, in FILM_VERSIONS order): nothing is queued.
   * Ask which one, then call grab.auto again with `version`; Auto then ranks, picks and falls back within it only.
   */
  | { status: 'needsVersion'; title: string; versions: VersionFound[] }
  /** Same item already waiting or downloading: "“<title>” is already on its way." */
  | { status: 'alreadyQueued'; title: string }
  /**
   * "No good match, try Interactive". `waiting` names the sites left out because their
   * "I am human" check was on screen: when the person passes it, Auto runs again.
   */
  | { status: 'noMatch'; title: string; waiting: string[] }
  /**
   * Video, a movie or one episode. No copy fits every setting, but `copy` has the wanted sound and misses only on
   * what `nearMiss` says (few sharers, bigger than allowed, extra sound languages). Nothing is queued: ask, then call
   * grab.auto again with `take: id` to take that copy.
   */
  | { status: 'needsNearMiss'; title: string; id: string; copy: ConfirmCopy; nearMiss: NearMiss }
  /**
   * Video. Copies were found, but every one misses the resolution or size limits: `copy` is the best of them and
   * `outside` says what it misses. One question per request: a season or a show that takes several copies has `plan`
   * instead, which tells of them all. `left`: how many of the episodes asked for are not in the copy. `waiting`: sites whose check is still open, where a better copy may be.
   * Answered like the near miss above.
   */
  | { status: 'needsNearMiss'; title: string; id: string; copy: ConfirmCopy; outside: OutsideLimits; left: number; waiting: string[] }
  | { status: 'needsNearMiss'; title: string; id: string; plan: OutsidePlan; waiting: string[] }
  /**
   * Video. Copies were found that would do but lack a must-have spoken language (`musts`, ISO 639-1) (SPEC › Quality
   * for Auto › When nothing fits): the closest ones, best first, each saying what it lacks. Nothing is queued: call
   * grab.auto again with `take: <copy id>` to queue one (no new search), or ask for other languages.
   */
  | { status: 'needsClosest'; title: string; musts: string[]; copies: ClosestCopy[] }
  /**
   * Video, a movie or one episode. The best copy has the spoken languages asked for, but its name says it carries
   * other subtitles than `missing`, and no comparable copy has them. Nothing is queued: call grab.auto again with
   * `take: id` to take it without them.
   */
  | { status: 'needsSubtitles'; title: string; id: string; copy: ConfirmCopy; missing: AudioLanguage[] }
  /**
   * Video, before anything is searched: the must-have spoken languages asked for will probably find nothing
   * (`warning`). Call grab.auto again with `anyway: true`, or with the suggestion's languages.
   */
  | { status: 'unlikelyLanguages'; title: string; warning: LanguageWarning }
  /**
   * Direct torrent download and this computer does not seem to be behind a VPN: ask first. Nothing was queued;
   * call again with `vpnAccepted: true` when the person goes on.
   */
  | { status: 'needsVpnConfirm'; title: string }
  /** Movie/episode not released yet. */
  | { status: 'notOut'; title: string; releaseDate: string }

/** One download Auto would start, as grab.decide reports it. */
export interface DecidedCopy {
  /** What this download is for: the movie, one episode, a season, the song or album, the book or volume. */
  target: GrabTarget
  method: DownloadMethodKind
  /** Torrent: the copy's name as the site lists it (the Interactive row's rawName). YouTube Music: the video's title. Z-Library: the book's title there. */
  name: string
  /** The torrent site, or Z-Library; null for YouTube Music. */
  site: string | null
  sizeBytes: number | null
  /** The episodes, songs or volumes taken from it. */
  items: { title: string; season: number | null; episode: number | null }[]
  /** The next copies Auto would move to if this one never starts, by name, best first. */
  fallbacks: string[]
}

/**
 * What grab.decide answers: Auto's own decision, with nothing queued and nothing kept for a later answer. `picked`
 * is the copies Auto would queue (where grab.auto answers `queued`); every other status is what grab.auto would say.
 * The VPN warning is never given, since nothing is downloaded.
 */
export type GrabDecision = Exclude<GrabOutcome, { status: 'queued' } | { status: 'needsVpnConfirm' }> | { status: 'picked'; title: string; copies: DecidedCopy[] }
