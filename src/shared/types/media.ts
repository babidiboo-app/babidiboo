// Movies and TV shows as the screens show them. Built by the TMDB service (src/main/services/tmdb),
// with marks filled from download history. Text follows the app language (TMDB `language=`).

/** "Downloaded" / "Partly downloaded" / nothing. Never re-checked against disk (SPEC L141). */
export type Mark = 'downloaded' | 'partly' | 'none'

/** Someone on a details page. `id` is their TMDB person id: it opens the page of everything they made. */
export interface Person {
  id: number
  name: string
  /** Character for cast; "" for directors and creators. */
  role: string
  /** `babi-img://tmdb/<size>/<file>` (the main process fetches and caches it) or null when TMDB has no photo. */
  photoUrl: string | null
}

/** A genre as TMDB names it in the app language. Movie and show genres have different ids. */
export interface Genre {
  id: number
  name: string
}

export interface MovieHit {
  tmdbId: number
  title: string
  /** "2024", or "" when TMDB has no date. */
  year: string
  /** `babi-img://tmdb/w342/<file>` (~342 px wide poster), or null. */
  posterUrl: string | null
  /**
   * ISO 639-1 language whose poster replaces `posterUrl` once fetched (`movies.poster`), so results show at
   * once and the original-language poster (SPEC "Titles and posters") fills in afterwards. null: `posterUrl`
   * is already the one to show.
   */
  posterLanguage: string | null
  /** 0–10, null = "Not rated yet". */
  rating: number | null
  tagline: string
  genres: string[]
  /** YYYY-MM-DD or null. */
  releaseDate: string | null
  /** Release date is still ahead: Auto/Interactive are disabled, mark reads "Not out yet". */
  notOut: boolean
  mark: Mark
}

/** A movie's own page. Its genres carry ids (a card's are plain names) so each opens the genre's page. */
export interface MovieDetails extends Omit<MovieHit, 'genres'> {
  genres: Genre[]
  overview: string
  runtimeMin: number | null
  /** ISO 639-1 language the movie was made in ("en", "ja"); null when TMDB does not say. Drives "Original version" audio. */
  originalLanguage: string | null
  director: Person[]
  cast: Person[]
  /** TMDB `belongs_to_collection`: the other movies of the series, oldest first, this movie excluded. */
  collection: { id: number; name: string; parts: MovieHit[] } | null
}

export interface ShowHit {
  tmdbId: number
  title: string
  year: string
  posterUrl: string | null
  /** As MovieHit.posterLanguage (`tv.poster`). */
  posterLanguage: string | null
  rating: number | null
  /** "Returning Series", "Ended", … as TMDB says it, localized. */
  status: string
  network: string
  seasonCount: number
  episodeCount: number
  mark: Mark
}

/**
 * What a tab shows before any search: titles like the ones the user downloaded most recently ('history'),
 * or, with nothing of that kind downloaded yet, what is popular this week ('popular').
 */
export interface Recommended<T> {
  basis: 'history' | 'popular'
  items: T[]
}

export interface Episode {
  season: number
  number: number
  title: string
  /** YYYY-MM-DD or null. */
  airDate: string | null
  /** airDate is today or earlier. Only aired episodes count for marks and Auto. */
  aired: boolean
  /** null when TMDB gives no length for it. */
  runtimeMin: number | null
  stillUrl: string | null
  mark: Mark
}

export interface Season {
  number: number
  name: string
  year: string
  posterUrl: string | null
  episodeCount: number
  airedCount: number
  mark: Mark
  episodes: Episode[]
}

export interface ShowDetails extends ShowHit {
  overview: string
  /** Typical episode length in minutes: TMDB episode_run_time, else the median of the episodes' runtimes; null when unknown. */
  runtimeMin: number | null
  /** ISO 639-1 language the show was made in; null when TMDB does not say. */
  originalLanguage: string | null
  genres: Genre[]
  createdBy: Person[]
  cast: Person[]
  /** Season 0 (specials) excluded. */
  seasons: Season[]
}

/** Everything one person is in or made, from TMDB combined credits: each title once, most popular first. */
export interface PersonCredits {
  movies: MovieHit[]
  shows: ShowHit[]
}
