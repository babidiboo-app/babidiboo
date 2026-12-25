// Pure translation of TMDB's JSON into the shapes the screens use (src/shared/types/media.ts).
// No I/O here: the service fetches, this file maps, which keeps every rule below testable alone.
import type { Episode, Genre, Language, Mark, MovieHit, Person, Season, ShowHit } from '@shared/types'
import type {
  RawAggregateCast,
  RawCast,
  RawCombinedCredits,
  RawCredit,
  RawCrew,
  RawEpisode,
  RawGenre,
  RawMovie,
  RawMovieResult,
  RawSeason,
  RawSeasonSummary,
  RawShow,
  RawShowResult
} from './raw'

/** Posters, stills and photos are served by the babi-img://tmdb source (see images.ts). */
export const IMAGE_ORIGIN = 'babi-img://tmdb'

export const POSTER_SIZE = 'w342'
export const PHOTO_SIZE = 'w185'
export const STILL_SIZE = 'w300'

/** How many cast members a details page shows. */
export const CAST_LIMIT = 20

export function imageUrl(size: string, path: string | null | undefined): string | null {
  if (!path) return null
  return `${IMAGE_ORIGIN}/${size}/${path.replace(/^\//, '')}`
}

/** Today as YYYY-MM-DD in the user's own time zone (an episode "airs today" on their calendar). */
export function localDate(now: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`
}

/** TMDB sends "" for an unknown date; the screens want null. */
export function dateOrNull(value: string | null | undefined): string | null {
  return value && /^\d{4}-\d{2}-\d{2}$/.test(value) ? value : null
}

export const yearOf = (date: string | null): string => (date ? date.slice(0, 4) : '')

/** 0–10 with one decimal, or null when nobody voted yet ("Not rated yet"). */
export function ratingOf(average: number | undefined, votes: number | undefined): number | null {
  if (!votes || votes <= 0 || average === undefined) return null
  return Math.round(average * 10) / 10
}

/**
 * Downloaded when every one of `total` is marked, Partly when only some are, none otherwise.
 * `done` counts only items that count (aired episodes).
 */
export function markOf(done: number, total: number): Mark {
  if (done <= 0 || total <= 0) return 'none'
  return done >= total ? 'downloaded' : 'partly'
}

export function movieHit(raw: RawMovieResult, genres: string[], tagline: string, today: string, mark: Mark, posterLanguage: string | null = null): MovieHit {
  const releaseDate = dateOrNull(raw.release_date)
  return {
    tmdbId: raw.id,
    title: raw.title ?? raw.original_title ?? '',
    year: yearOf(releaseDate),
    posterUrl: imageUrl(POSTER_SIZE, raw.poster_path),
    posterLanguage,
    rating: ratingOf(raw.vote_average, raw.vote_count),
    tagline,
    genres,
    releaseDate,
    notOut: releaseDate !== null && releaseDate > today,
    mark
  }
}

/** A title reduced to its letters and digits, accents folded: "Amélie" and "AMELIE!" are the same name. */
export const sameName = (title: string): string =>
  title
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '')

/** Premiere, limited theatrical, theatrical, digital: the releases a copy may be named after (not physical or TV). */
const NAMED_AFTER = new Set([1, 2, 3, 4])

/**
 * The years a film came out somewhere: TMDB's release year first, then every other year of a premiere, a
 * cinema or a digital release in any country, in order. Copies are named after any of them (Plan 9 from
 * Outer Space premiered in 1957, opened in 1959, and its copies say 1959). Empty when TMDB gives no release date.
 */
export function releaseYears(raw: RawMovie): number[] {
  const main = Number(yearOf(dateOrNull(raw.release_date)))
  if (!main) return []
  const others = new Set<number>()
  for (const country of raw.release_dates?.results ?? []) {
    for (const r of country.release_dates ?? []) {
      // These dates carry a time ("1959-07-22T00:00:00.000Z").
      const year = Number(yearOf(dateOrNull(r.release_date?.slice(0, 10))))
      if (r.type !== undefined && NAMED_AFTER.has(r.type) && year && year !== main) others.add(year)
    }
  }
  return [main, ...[...others].sort((a, b) => a - b)]
}

export const genresOf = (genres: RawGenre[] | undefined): Genre[] => (genres ?? []).map((g) => ({ id: g.id, name: g.name }))

type Named = { id?: number; name?: string; profile_path?: string | null }
const hasPerson = <T extends Named>(c: T): c is T & { id: number; name: string } => !!c.id && !!c.name
const personOf = (c: Named & { id: number; name: string }, role: string): Person => ({
  id: c.id,
  name: c.name,
  role,
  photoUrl: imageUrl(PHOTO_SIZE, c.profile_path)
})

export function castOf(cast: RawCast[] | undefined): Person[] {
  return (cast ?? [])
    .filter(hasPerson)
    .slice(0, CAST_LIMIT)
    .map((c) => personOf(c, c.character ?? ''))
}

/** Show cast: one entry per actor with their main character (aggregate credits list every role). */
export function aggregateCastOf(cast: RawAggregateCast[] | undefined): Person[] {
  return (cast ?? [])
    .filter(hasPerson)
    .slice(0, CAST_LIMIT)
    .map((c) => personOf(c, c.roles?.[0]?.character ?? ''))
}

/** Each director once, in TMDB's order. */
export function directorsOf(crew: RawCrew[] | undefined): Person[] {
  return peopleOf((crew ?? []).filter((c) => c.job === 'Director'))
}

/** Each person once (by TMDB id), in the order given, with no role. */
export function peopleOf(people: Named[] | undefined): Person[] {
  const seen = new Set<number>()
  return (people ?? []).filter(hasPerson).flatMap((c) => {
    if (seen.has(c.id)) return []
    seen.add(c.id)
    return [personOf(c, '')]
  })
}

/** How many titles a person's page lists at most, per kind (a prolific actor has hundreds of lines). */
export const CREDITS_LIMIT = { movies: 40, shows: 20 }
/** Crew work that makes a title "theirs"; producing, thanks and the like do not. */
const MADE_IT: Record<string, true> = { Director: true, Creator: true, Writer: true, Screenplay: true }
/** TMDB genres of programmes, not stories: News, Reality, Talk. */
export const NOT_STORIES = [10763, 10764, 10767]
/** "Self", "Himself", "Self - Guest": an appearance as themselves, not a part. */
const AS_SELF = /^(self|himself|herself|themselves)\b/i

/**
 * The titles of a person's page, from TMDB combined credits: every part played and every title
 * directed, written or created, each title once, adult titles and talk/news/reality appearances
 * left out, most popular first, then newest.
 */
export function creditsOf(raw: RawCombinedCredits): { movies: RawCredit[]; shows: RawCredit[] } {
  const seen = new Set<string>()
  const lines = [...(raw.cast ?? []).filter((c) => !AS_SELF.test(c.character ?? '')), ...(raw.crew ?? []).filter((c) => MADE_IT[c.job ?? ''])]
  const kept = lines.filter((c) => {
    if (c.adult || (c.genre_ids ?? []).some((g) => NOT_STORIES.includes(g))) return false
    if (c.media_type !== 'movie' && c.media_type !== 'tv') return false
    const key = `${c.media_type}:${c.id}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  const date = (c: RawCredit) => dateOrNull(c.media_type === 'movie' ? c.release_date : c.first_air_date) ?? ''
  kept.sort((a, b) => (b.popularity ?? 0) - (a.popularity ?? 0) || date(b).localeCompare(date(a)))
  return {
    movies: kept.filter((c) => c.media_type === 'movie').slice(0, CREDITS_LIMIT.movies),
    shows: kept.filter((c) => c.media_type === 'tv').slice(0, CREDITS_LIMIT.shows)
  }
}

/** TMDB sends show status in English whatever `language=` says; the other languages get their own words. */
const STATUS_TEXT: Partial<Record<Language, Record<string, string>>> = {
  fr: {
    'Returning Series': 'En cours',
    Ended: 'Terminée',
    Canceled: 'Annulée',
    'In Production': 'En production',
    Planned: 'Prévue',
    Pilot: 'Pilote'
  },
  de: {
    'Returning Series': 'Laufend',
    Ended: 'Beendet',
    Canceled: 'Eingestellt',
    'In Production': 'In Produktion',
    Planned: 'Geplant',
    Pilot: 'Pilotfolge'
  },
  nl: {
    'Returning Series': 'Loopt nog',
    Ended: 'Afgelopen',
    Canceled: 'Stopgezet',
    'In Production': 'In productie',
    Planned: 'Gepland',
    Pilot: 'Pilot'
  }
}

export function statusText(status: string | undefined, language: Language): string {
  if (!status) return ''
  return STATUS_TEXT[language]?.[status] ?? status
}

/** Counts the regular seasons (season 0 = specials is not one). */
export const regularSeasons = <T extends { season_number: number }>(seasons: T[] | undefined): T[] =>
  (seasons ?? []).filter((s) => s.season_number > 0).sort((a, b) => a.season_number - b.season_number)

export function showHit(raw: RawShowResult | RawShow, language: Language, mark: Mark, posterLanguage: string | null = null): ShowHit {
  const detailed = 'seasons' in raw || 'number_of_seasons' in raw ? (raw as RawShow) : undefined
  const firstAir = dateOrNull(raw.first_air_date)
  const seasons = regularSeasons(detailed?.seasons)
  return {
    tmdbId: raw.id,
    title: raw.name ?? raw.original_name ?? '',
    year: yearOf(firstAir),
    posterUrl: imageUrl(POSTER_SIZE, raw.poster_path),
    posterLanguage,
    rating: ratingOf(raw.vote_average, raw.vote_count),
    status: statusText(detailed?.status, language),
    network: detailed?.networks?.[0]?.name ?? '',
    seasonCount: seasons.length,
    episodeCount: seasons.reduce((sum, s) => sum + (s.episode_count ?? 0), 0),
    mark
  }
}

export const episodeKey = (season: number, episode: number): string => `${season}x${episode}`

function episodeOf(raw: RawEpisode, season: number, today: string, downloaded: ReadonlySet<string>): Episode {
  const airDate = dateOrNull(raw.air_date)
  const aired = airDate !== null && airDate <= today
  return {
    season,
    number: raw.episode_number,
    title: raw.name ?? '',
    airDate,
    aired,
    runtimeMin: raw.runtime || null,
    stillUrl: imageUrl(STILL_SIZE, raw.still_path),
    mark: downloaded.has(episodeKey(season, raw.episode_number)) ? 'downloaded' : 'none'
  }
}

/**
 * One Season from its summary (always there) and, when it could be fetched, its episode list.
 * Marks follow SPEC "Library model": compared against the episodes that have aired.
 */
export function seasonOf(summary: RawSeasonSummary, fetched: RawSeason | undefined, today: string, downloaded: ReadonlySet<string>): Season {
  const number = summary.season_number
  const episodes = (fetched?.episodes ?? [])
    .map((e) => episodeOf(e, number, today, downloaded))
    .sort((a, b) => a.number - b.number)
  const aired = episodes.filter((e) => e.aired)
  const airedDownloaded = aired.filter((e) => e.mark === 'downloaded').length
  return {
    number,
    name: fetched?.name ?? summary.name ?? '',
    year: yearOf(dateOrNull(fetched?.air_date ?? summary.air_date)),
    posterUrl: imageUrl(POSTER_SIZE, fetched?.poster_path ?? summary.poster_path),
    episodeCount: episodes.length,
    airedCount: aired.length,
    mark: markOf(airedDownloaded, aired.length),
    episodes
  }
}

/** Show mark: across every season's aired episodes. */
export function showMark(seasons: Season[]): Mark {
  let aired = 0
  let done = 0
  for (const season of seasons) {
    aired += season.airedCount
    done += season.episodes.filter((e) => e.aired && e.mark === 'downloaded').length
  }
  return markOf(done, aired)
}

/** TMDB's own episode_run_time when it has one, else the median of what the episodes say. */
export function typicalRuntime(runTimes: number[] | undefined, raw: RawSeason[]): number | null {
  const given = runTimes?.find((n) => n > 0)
  if (given) return given
  const minutes = raw
    .flatMap((s) => s.episodes ?? [])
    .map((e) => e.runtime)
    .filter((n): n is number => typeof n === 'number' && n > 0)
    .sort((a, b) => a - b)
  if (minutes.length === 0) return null
  const mid = Math.floor(minutes.length / 2)
  return minutes.length % 2 ? minutes[mid]! : Math.round((minutes[mid - 1]! + minutes[mid]!) / 2)
}
