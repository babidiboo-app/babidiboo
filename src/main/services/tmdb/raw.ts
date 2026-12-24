// The slice of TMDB's v3 JSON this service reads. Everything is optional or nullable on purpose:
// TMDB leaves fields out for obscure titles, and a missing field must never crash a page.

export interface RawGenre {
  id: number
  name: string
}

export interface RawCast {
  id?: number
  name?: string
  character?: string
  profile_path?: string | null
}

export interface RawCrew {
  id?: number
  name?: string
  job?: string
  profile_path?: string | null
}

export interface RawAggregateCast {
  id?: number
  name?: string
  profile_path?: string | null
  roles?: { character?: string }[]
}

export interface RawMovieResult {
  id: number
  title?: string
  original_title?: string
  original_language?: string
  overview?: string
  release_date?: string | null
  poster_path?: string | null
  vote_average?: number
  vote_count?: number
  genre_ids?: number[]
}

export interface RawMovie extends RawMovieResult {
  tagline?: string
  genres?: RawGenre[]
  runtime?: number | null
  belongs_to_collection?: { id: number; name?: string } | null
  credits?: { cast?: RawCast[]; crew?: RawCrew[] }
  imdb_id?: string | null
  external_ids?: { imdb_id?: string | null }
  /** Every release per country; `type` 1 premiere, 2 limited theatrical, 3 theatrical, 4 digital, 5 physical, 6 TV. */
  release_dates?: { results?: { iso_3166_1?: string; release_dates?: { type?: number; release_date?: string | null }[] }[] }
  /** Other names it goes by, per country (a romanized original title, a dub title, …). */
  alternative_titles?: { titles?: { title?: string }[] }
}

export interface RawCollection {
  id: number
  name?: string
  parts?: RawMovieResult[]
}

export interface RawShowResult {
  id: number
  name?: string
  original_name?: string
  original_language?: string
  overview?: string
  first_air_date?: string | null
  poster_path?: string | null
  vote_average?: number
  vote_count?: number
}

export interface RawSeasonSummary {
  season_number: number
  name?: string
  air_date?: string | null
  poster_path?: string | null
  episode_count?: number
}

export interface RawEpisode {
  season_number?: number
  episode_number: number
  name?: string
  air_date?: string | null
  runtime?: number | null
  still_path?: string | null
}

export interface RawSeason extends RawSeasonSummary {
  episodes?: RawEpisode[]
}

export interface RawShow extends RawShowResult {
  genres?: RawGenre[]
  status?: string
  networks?: { name?: string }[]
  created_by?: { id?: number; name?: string; profile_path?: string | null }[]
  number_of_seasons?: number
  number_of_episodes?: number
  episode_run_time?: number[]
  seasons?: RawSeasonSummary[]
  aggregate_credits?: { cast?: RawAggregateCast[] }
  external_ids?: { imdb_id?: string | null; tvdb_id?: number | null }
  /** Other names it goes by, per country. TMDB lists a show's under `results`, a movie's under `titles`. */
  alternative_titles?: { results?: { title?: string }[] }
  tagline?: string
}

/** One entry of TMDB's /images lists. `iso_639_1` is null for a picture without text. */
export interface RawImage {
  file_path?: string
  iso_639_1?: string | null
  vote_average?: number
  vote_count?: number
}

export interface RawImages {
  posters?: RawImage[]
}

export interface RawPage<T> {
  results?: T[]
}

/** One line of /person/{id}/combined_credits: a movie or a show, with the part this person had in it. */
export interface RawCredit extends RawMovieResult, RawShowResult {
  media_type?: string
  popularity?: number
  adult?: boolean
  /** Cast lines. */
  character?: string
  /** Crew lines. */
  job?: string
}

export interface RawCombinedCredits {
  cast?: RawCredit[]
  crew?: RawCredit[]
}
