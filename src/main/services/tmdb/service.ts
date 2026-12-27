import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { AppError } from '@shared/errors'
import type { Language, Mark, MovieDetails, MovieHit, PersonCredits, Recommended, ShowDetails, ShowHit } from '@shared/types'
import type { ServiceDeps } from '../deps'
import { TMDB_EMBEDDED_TOKEN } from './embedded-key'
import {
  aggregateCastOf,
  castOf,
  creditsOf,
  dateOrNull,
  directorsOf,
  genresOf,
  imageUrl,
  localDate,
  movieHit,
  NOT_STORIES,
  peopleOf,
  POSTER_SIZE,
  regularSeasons,
  releaseYears,
  sameName,
  seasonOf,
  showHit,
  showMark,
  typicalRuntime,
  yearOf
} from './mapping'
import { rankResults, typoNeighbours, withoutShortWords } from './rank'
import { mergeRecommendations, RECOMMENDED_LIMIT, SEED_LIMIT } from './recommend'
import type {
  RawCollection,
  RawCombinedCredits,
  RawImages,
  RawMovie,
  RawMovieResult,
  RawPage,
  RawSeason,
  RawShow,
  RawShowResult
} from './raw'
import { languageOf, pickPoster, pickTitle, showsOriginal } from './titles'

export interface TmdbService {
  searchMovies(query: string): Promise<MovieHit[]>
  movieDetails(tmdbId: number): Promise<MovieDetails>
  searchShows(query: string): Promise<ShowHit[]>
  showDetails(tmdbId: number): Promise<ShowDetails>
  /** Everything one person played in, directed, wrote or created (their page). */
  personCredits(personId: number): Promise<PersonCredits>
  /** The most popular movies of one TMDB movie genre. */
  moviesByGenre(genreId: number): Promise<MovieHit[]>
  /** The most popular shows of one TMDB TV genre. */
  showsByGenre(genreId: number): Promise<ShowHit[]>
  /** Before any search: like the movies downloaded last, else this week's trending movies. */
  recommendedMovies(): Promise<Recommended<MovieHit>>
  /** Before any search: like the shows downloaded from last, else this week's trending shows. */
  recommendedShows(): Promise<Recommended<ShowHit>>
  /** A movie page's "If you like this": TMDB's recommendations for that movie, downloaded ones marked. */
  moviesLike(tmdbId: number): Promise<MovieHit[]>
  /** A show page's "If you like this": TMDB's recommendations for that show, downloaded ones marked. */
  showsLike(tmdbId: number): Promise<ShowHit[]>
  /**
   * For indexer queries and naming: IMDb id, TVDB id (shows), the title as originally released, and (movies) every
   * year it came out somewhere (premiere, cinema, digital; any country), TMDB's release year first. A show has no
   * release years here. `otherTitles` are the other names TMDB lists for it (romanized original, dub titles, …):
   * too many to ask the sites for, but copies are often named after one of them.
   */
  externalIds(
    kind: 'movie' | 'show',
    tmdbId: number
  ): Promise<{ imdbId: string | null; tvdbId: number | null; titles: string[]; otherTitles: string[]; releaseYears: number[] }>
  /**
   * The poster in a hit's `posterLanguage` (babi-img:// address), or null when TMDB has none or cannot be
   * reached. Asked by the screens after showing the hit, never waited for by a search or a details page.
   */
  originalPoster(kind: 'movie' | 'show', tmdbId: number, language: string): Promise<string | null>
  /**
   * The release years of other films with the same English or original title (Dune 1984 for Dune 2021), so a copy
   * of one is not taken for the other. One search, asked once per Auto or list; empty when TMDB cannot be reached.
   */
  namesakeYears(tmdbId: number): Promise<number[]>
  /** Japanese, Korean and Chinese series of that name, in the app's language and in their own: what a manga is called there. */
  asianSeries(query: string): Promise<{ name: string; original: string }[]>
}

export interface TmdbOptions {
  /** Clock, injected in tests. */
  now?: () => Date
  /** The titles a mistyped search is read against, most voted first; the shipped list by default. */
  titles?: TitleList
}

interface TitleList {
  movies: readonly string[]
  shows: readonly string[]
}

/**
 * TMDB's titles ship as a file of their own (scripts/release/README.md › TMDB title list), read on the
 * first mistyped search: 1.6 MB the app would otherwise parse at every start. Without it a typo
 * search only finds what TMDB finds.
 */
function loadTitles(file: string): TitleList {
  try {
    const list = JSON.parse(readFileSync(file, 'utf8')) as TitleList
    return { movies: list.movies ?? [], shows: list.shows ?? [] }
  } catch (error) {
    console.warn(`[tmdb] title list unreadable, typo search falls back to TMDB alone: ${(error as Error).message}`)
    return { movies: [], shows: [] }
  }
}

const API = 'https://api.themoviedb.org/3'
const MINUTE = 60_000
/** Search answers change slowly, details more slowly still, the genre list and recommendations hardly ever. */
const TTL = { search: 10 * MINUTE, details: 60 * MINUTE, genres: 24 * 60 * MINUTE, recommended: 24 * 60 * MINUTE }
const CACHE_LIMIT = 400
/** A show card shows seasons and network, which only the show's own page has: look up this many. */
const SHOW_SEARCH_LIMIT = 12
const MOVIE_SEARCH_LIMIT = 20
/** TMDB lets one request append at most 20 sub-requests. */
const APPEND_LIMIT = 20
/** Titles a mistyped search may have meant, asked of TMDB besides the words typed. */
const TYPO_GUESSES = 2

const LOCALE: Record<Language, string> = { en: 'en-US', fr: 'fr-FR', de: 'de-DE', nl: 'nl-NL' }

interface CacheEntry {
  at: number
  value: Promise<unknown>
}

/** v4 read tokens are JWTs and go in a Bearer header; a v3 API key is 32 hex digits and goes in the URL. */
const isBearerToken = (key: string): boolean => key.startsWith('eyJ')

export function createTmdbService(deps: ServiceDeps, options: TmdbOptions = {}): TmdbService {
  const now = options.now ?? (() => new Date())
  // paths.bin is <resources>/bin when packaged and resources/bin in dev: the list sits beside it.
  let loaded: TitleList | undefined
  const titles = (): TitleList => (loaded ??= options.titles ?? loadTitles(join(dirname(deps.paths.bin), 'tmdb-titles.json')))
  const cache = new Map<string, CacheEntry>()

  const language = (): Language => deps.settings.get().language
  const originalTitles = (): boolean => deps.settings.get().originalTitles

  /**
   * The poster with the most votes in `spoken`, as a babi-img:// address; null when TMDB has no picture
   * for it or the picture list cannot be had (the card keeps the app-language poster it already shows).
   */
  async function originalPoster(kind: 'movie' | 'show', tmdbId: number, spoken: string): Promise<string | null> {
    try {
      const path = kind === 'movie' ? `/movie/${tmdbId}/images` : `/tv/${tmdbId}/images`
      const images = await api<RawImages>(path, { include_image_language: `${spoken},null` }, TTL.details)
      return imageUrl(POSTER_SIZE, pickPoster(images.posters ?? [], spoken))
    } catch (error) {
      if (error instanceof AppError) return null
      throw error
    }
  }

  /**
   * Title of one result under "Titles and posters" (SPEC), and the language whose poster should replace
   * the app-language one: the original title and language, unless the setting is off or the original
   * title is not Latin. The poster itself is not waited for here (`originalPoster`, asked by the screens
   * after the results show).
   */
  function shown(raw: { original_language?: string }, uiTitle: string | undefined, originalTitle: string | undefined): { title: string; posterLanguage: string | null } {
    const wanted = originalTitles()
    const title = pickTitle(uiTitle, originalTitle, wanted)
    const spoken = raw.original_language
    const later = showsOriginal(wanted, originalTitle) && !!spoken && spoken !== languageOf(LOCALE[language()])
    return { title, posterLanguage: later ? spoken : null }
  }

  const showMovie = <T extends RawMovieResult>(raw: T): { raw: T; posterLanguage: string | null } => {
    const s = shown(raw, raw.title, raw.original_title)
    return { raw: { ...raw, title: s.title }, posterLanguage: s.posterLanguage }
  }

  const showShow = (raw: RawShowResult | RawShow, mark: Mark): ShowHit => {
    const s = shown(raw, raw.name, raw.original_name)
    return showHit({ ...raw, name: s.title }, language(), mark, s.posterLanguage)
  }

  /** Every distinct non-empty name, in the order given. */
  const namesOf = (...names: (string | undefined)[]): string[] => [...new Set(names.filter((n): n is string => !!n && n.trim() !== ''))]

  /** The user's own key when they gave one, else the embedded one. */
  function credentials(): { bearer: string | null; apiKey: string | null } {
    const own = deps.settings.secret('tmdbKey')?.trim()
    const key = own || TMDB_EMBEDDED_TOKEN
    return isBearerToken(key) ? { bearer: key, apiKey: null } : { bearer: null, apiKey: key }
  }

  async function fetchJson<T>(path: string, params: Record<string, string>): Promise<T> {
    const { bearer, apiKey } = credentials()
    const query = new URLSearchParams(params)
    if (apiKey) query.set('api_key', apiKey)
    const res = await deps.http.request({
      url: `${API}${path}?${query.toString()}`,
      headers: { accept: 'application/json', ...(bearer ? { authorization: `Bearer ${bearer}` } : {}) }
    })
    if (res.status === 401) throw new AppError('FORBIDDEN', 'TMDB refused the API key')
    if (res.status === 404) throw new AppError('NOT_FOUND', `TMDB has nothing at ${path}`)
    if (res.status < 200 || res.status >= 300) throw new AppError('NETWORK', `HTTP ${res.status} from api.themoviedb.org`)
    try {
      return JSON.parse(new TextDecoder().decode(res.body)) as T
    } catch (error) {
      throw new AppError('NETWORK', 'Unreadable answer from api.themoviedb.org', { cause: error })
    }
  }

  /** One TMDB call, localized, remembered for `ttl` (concurrent identical calls share one request). */
  function api<T>(path: string, params: Record<string, string>, ttl: number, lang: Language = language()): Promise<T> {
    const query = { ...params, language: LOCALE[lang] }
    const key = `${path}?${new URLSearchParams(Object.entries(query).sort(([a], [b]) => a.localeCompare(b))).toString()}`
    const hit = cache.get(key)
    if (hit && now().getTime() - hit.at < ttl) return hit.value as Promise<T>
    const value = fetchJson<T>(path, query)
    cache.delete(key)
    cache.set(key, { at: now().getTime(), value })
    value.catch(() => {
      if (cache.get(key)?.value === value) cache.delete(key)
    })
    if (cache.size > CACHE_LIMIT) cache.delete(cache.keys().next().value as string)
    return value
  }

  const genreTable = async (kind: 'movie'): Promise<Map<number, string>> => {
    const raw = await api<{ genres?: { id: number; name: string }[] }>(`/genre/${kind}/list`, {}, TTL.genres)
    return new Map((raw.genres ?? []).map((g) => [g.id, g.name]))
  }

  /**
   * One TMDB search, ranked. A query with short words ("pride and prejudice") is asked once more
   * without them, and both answers are ranked together (SPEC "Search"): TMDB leaves out "Pride &
   * Prejudice" (2005) for "pride and prejudice" while listing other films of that name, so a good
   * first answer does not prove nothing is missing. TMDB forgives no typo, so the titles of `list`
   * the words typed find only with a typo ("Spidreman" → "Spider-Man") are asked too (SPEC "Search
   * and name matching"). Those extra answers may fail: the first one still stands.
   */
  async function searchRanked<T extends { id: number }>(
    path: string,
    text: string,
    list: readonly string[],
    view: (result: T) => { titles: (string | undefined)[]; votes: number | undefined }
  ): Promise<T[]> {
    const ask = async (query: string): Promise<T[]> =>
      (await api<RawPage<T>>(path, { query, include_adult: 'false' }, TTL.search)).results ?? []
    const tolerated = async (query: string): Promise<T[]> => {
      try {
        return await ask(query)
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        return []
      }
    }
    let results = await ask(text)
    const merge = (more: T[]): void => {
      const seen = new Set(results.map((r) => r.id))
      results = [...results, ...more.filter((r) => !seen.has(r.id))]
    }
    const shorter = withoutShortWords(text)
    if (shorter) merge(await tolerated(shorter))
    const meant = typoNeighbours(text, list, results.flatMap((r) => view(r).titles), TYPO_GUESSES)
    for (const more of await Promise.all(meant.map(tolerated))) merge(more)
    return rankResults(results, text, view)
  }

  // ── what the app already downloaded (SPEC "Library model") ───────────────────────────────────
  function downloadedMovies(ids: number[]): Set<number> {
    if (ids.length === 0) return new Set()
    const rows = deps.db
      .prepare(`SELECT DISTINCT tmdb_id FROM history WHERE item_kind = 'movie' AND tmdb_id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as { tmdb_id: number }[]
    return new Set(rows.map((r) => r.tmdb_id))
  }

  function showsWithDownloads(ids: number[]): Set<number> {
    if (ids.length === 0) return new Set()
    const rows = deps.db
      .prepare(`SELECT DISTINCT tmdb_id FROM history WHERE item_kind = 'episode' AND tmdb_id IN (${ids.map(() => '?').join(',')})`)
      .all(...ids) as { tmdb_id: number }[]
    return new Set(rows.map((r) => r.tmdb_id))
  }

  function downloadedEpisodes(showId: number): Set<string> {
    const rows = deps.db
      .prepare("SELECT DISTINCT season, episode FROM history WHERE item_kind = 'episode' AND tmdb_id = ?")
      .all(showId) as { season: number; episode: number }[]
    return new Set(rows.map((r) => `${r.season}x${r.episode}`))
  }

  /** The latest distinct movies (or shows, for episodes) downloaded, newest first. */
  function latestDownloads(kind: 'movie' | 'episode'): number[] {
    const rows = deps.db
      .prepare('SELECT tmdb_id FROM history WHERE item_kind = ? GROUP BY tmdb_id ORDER BY MAX(id) DESC LIMIT ?')
      .all(kind, SEED_LIMIT) as { tmdb_id: number }[]
    return rows.map((r) => r.tmdb_id)
  }

  // ── movies ───────────────────────────────────────────────────────────────────────────────────
  function movieHits(results: RawMovieResult[], genres: Map<number, string>, owned: Set<number>, today: string): MovieHit[] {
    return results.map((result) => {
      const { raw, posterLanguage } = showMovie(result)
      const names = (raw.genre_ids ?? []).flatMap((id) => genres.get(id) ?? [])
      return movieHit(raw, names, '', today, owned.has(raw.id) ? 'downloaded' : 'none', posterLanguage)
    })
  }

  async function searchMovies(query: string): Promise<MovieHit[]> {
    const text = query.trim()
    if (!text) return []
    const ranked = await searchRanked<RawMovieResult>('/search/movie', text, titles().movies, (r) => ({ titles: [r.title, r.original_title], votes: r.vote_count }))
    return listedMovies(ranked.slice(0, MOVIE_SEARCH_LIMIT))
  }

  /** Overview and tagline of a title nobody translated yet: fall back to English text rather than a blank page. */
  async function withEnglishGaps(raw: RawMovie): Promise<RawMovie> {
    if (language() === 'en' || raw.overview) return raw
    try {
      const english = await api<RawMovie>(`/movie/${raw.id}`, { append_to_response: 'credits' }, TTL.details, 'en')
      return { ...raw, overview: raw.overview || english.overview, tagline: raw.tagline || english.tagline }
    } catch (error) {
      if (error instanceof AppError) return raw
      throw error
    }
  }

  async function movieDetails(tmdbId: number): Promise<MovieDetails> {
    const first = await api<RawMovie>(`/movie/${tmdbId}`, { append_to_response: 'credits' }, TTL.details)
    const raw = await withEnglishGaps(first)
    const { raw: view, posterLanguage } = showMovie(raw)
    const today = localDate(now())
    const owned = downloadedMovies([tmdbId])
    const hit = movieHit(view, [], raw.tagline ?? '', today, owned.has(tmdbId) ? 'downloaded' : 'none', posterLanguage)
    return {
      ...hit,
      genres: genresOf(raw.genres),
      overview: raw.overview ?? '',
      runtimeMin: raw.runtime && raw.runtime > 0 ? raw.runtime : null,
      originalLanguage: raw.original_language || null,
      director: directorsOf(raw.credits?.crew),
      cast: castOf(raw.credits?.cast),
      collection: raw.belongs_to_collection ? await collectionOf(raw.belongs_to_collection.id, tmdbId, today) : null
    }
  }

  /** The other movies of the series, oldest first. A collection that cannot be fetched hides itself; the movie page still works. */
  async function collectionOf(id: number, self: number, today: string): Promise<MovieDetails['collection']> {
    let raw: RawCollection
    let genres: Map<number, string>
    try {
      raw = await api<RawCollection>(`/collection/${id}`, {}, TTL.details)
      genres = await genreTable('movie')
    } catch (error) {
      if (error instanceof AppError) return null
      throw error
    }
    const parts = (raw.parts ?? []).filter((p) => p.id !== self)
    const hits = await movieHits(parts, genres, downloadedMovies(parts.map((p) => p.id)), today)
    hits.sort((a, b) => (a.releaseDate ?? '9999').localeCompare(b.releaseDate ?? '9999'))
    return { id, name: raw.name ?? '', parts: hits }
  }

  // ── shows ────────────────────────────────────────────────────────────────────────────────────
  const showCore = (tmdbId: number) =>
    api<RawShow>(`/tv/${tmdbId}`, { append_to_response: 'aggregate_credits' }, TTL.details)

  /** Every regular season with its episodes, fetched a handful at a time with TMDB's append_to_response. */
  async function fetchSeasons(tmdbId: number, numbers: number[]): Promise<Map<number, RawSeason>> {
    const seasons = new Map<number, RawSeason>()
    for (let i = 0; i < numbers.length; i += APPEND_LIMIT) {
      const chunk = numbers.slice(i, i + APPEND_LIMIT)
      const answer = await api<Record<string, RawSeason | undefined>>(
        `/tv/${tmdbId}`,
        { append_to_response: chunk.map((n) => `season/${n}`).join(',') },
        TTL.details
      )
      for (const n of chunk) {
        const season = answer[`season/${n}`]
        if (season) seasons.set(n, season)
      }
    }
    return seasons
  }

  async function showDetails(tmdbId: number): Promise<ShowDetails> {
    const raw = await showCore(tmdbId)
    const lang = language()
    const today = localDate(now())
    const summaries = regularSeasons(raw.seasons)
    const fetched = await fetchSeasons(
      tmdbId,
      summaries.map((s) => s.season_number)
    )
    const downloaded = downloadedEpisodes(tmdbId)
    const seasons = summaries.map((s) => seasonOf(s, fetched.get(s.season_number), today, downloaded))
    let overview = raw.overview ?? ''
    if (!overview && lang !== 'en') {
      try {
        overview = (await api<RawShow>(`/tv/${tmdbId}`, { append_to_response: 'aggregate_credits' }, TTL.details, 'en')).overview ?? ''
      } catch (error) {
        if (!(error instanceof AppError)) throw error
      }
    }
    const hit = showShow(raw, showMark(seasons))
    return {
      ...hit,
      // Counts of what exists on TMDB right now, not just the first page of seasons.
      seasonCount: seasons.length,
      episodeCount: seasons.reduce((sum, s) => sum + s.episodeCount, 0),
      overview,
      genres: genresOf(raw.genres),
      createdBy: peopleOf(raw.created_by),
      cast: aggregateCastOf(raw.aggregate_credits?.cast),
      seasons,
      runtimeMin: typicalRuntime(raw.episode_run_time, [...fetched.values()]),
      originalLanguage: raw.original_language || null
    }
  }

  async function searchShows(query: string): Promise<ShowHit[]> {
    const text = query.trim()
    if (!text) return []
    const ranked = await searchRanked<RawShowResult>('/search/tv', text, titles().shows, (r) => ({ titles: [r.name, r.original_name], votes: r.vote_count }))
    const results = ranked.slice(0, SHOW_SEARCH_LIMIT)
    const touched = showsWithDownloads(results.map((r) => r.id))
    const hits: ShowHit[] = []
    for (const result of results) {
      const mark = await showMarkOf(result.id, touched)
      try {
        hits.push(showShow(await showCore(result.id), mark))
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        // The card still works without seasons and network.
        hits.push(showShow(result, mark))
      }
    }
    return hits
  }

  /** A mark compares the record with the episodes that have aired: only a show with downloads needs its full page. */
  async function showMarkOf(id: number, touched: Set<number>): Promise<Mark> {
    if (!touched.has(id)) return 'none'
    try {
      return (await showDetails(id)).mark
    } catch (error) {
      if (!(error instanceof AppError)) throw error
      return 'partly'
    }
  }

  /** Cards from list answers alone (discover, credits): no seasons or network, which only a show's own page has. */
  async function listedShows(results: RawShowResult[]): Promise<ShowHit[]> {
    const touched = showsWithDownloads(results.map((r) => r.id))
    const hits: ShowHit[] = []
    for (const result of results) {
      const mark = await showMarkOf(result.id, touched)
      hits.push(showShow(result, mark))
    }
    return hits
  }

  /** Movie cards with genre names and Downloaded marks; asks for nothing when there are no movies. */
  async function listedMovies(results: RawMovieResult[]): Promise<MovieHit[]> {
    if (results.length === 0) return []
    const genres = await genreTable('movie')
    return movieHits(results, genres, downloadedMovies(results.map((r) => r.id)), localDate(now()))
  }

  // ── people and genres (the pages a details page's names open) ──────────────────────────────
  async function personCredits(personId: number): Promise<PersonCredits> {
    const raw = await api<RawCombinedCredits>(`/person/${personId}/combined_credits`, {}, TTL.details)
    const { movies, shows } = creditsOf(raw)
    return { movies: await listedMovies(movies), shows: await listedShows(shows) }
  }

  async function moviesByGenre(genreId: number): Promise<MovieHit[]> {
    const page = await api<RawPage<RawMovieResult>>(
      '/discover/movie',
      { with_genres: String(genreId), sort_by: 'popularity.desc', include_adult: 'false' },
      TTL.search
    )
    return listedMovies(page.results ?? [])
  }

  async function showsByGenre(genreId: number): Promise<ShowHit[]> {
    // Talk shows and news top every "Comedy" list by popularity; they stay out unless asked for.
    const without = NOT_STORIES.filter((g) => g !== genreId).join(',')
    const page = await api<RawPage<RawShowResult>>(
      '/discover/tv',
      { with_genres: String(genreId), without_genres: without, sort_by: 'popularity.desc', include_adult: 'false', include_null_first_air_dates: 'false' },
      TTL.search
    )
    return listedShows(page.results ?? [])
  }

  // ── before any search (SPEC "Before any search") ─────────────────────────────────────────────
  /** One title's recommendations; the tab before any search and the details pages share the cached answer. */
  const recommendationsOf = async <R,>(path: 'movie' | 'tv', id: number): Promise<R[]> =>
    (await api<RawPage<R>>(`/${path}/${id}/recommendations`, { page: '1' }, TTL.recommended)).results ?? []

  /**
   * TMDB's recommendations for each seed, merged, without the seeds and what was downloaded. One seed
   * TMDB cannot answer is skipped; when none can be answered the error stands.
   */
  async function likeSeeds<R extends { id: number }>(path: 'movie' | 'tv', seeds: number[], owned: (ids: number[]) => Set<number>): Promise<R[]> {
    const lists: R[][] = []
    let failure: AppError | null = null
    for (const seed of seeds) {
      try {
        lists.push(await recommendationsOf<R>(path, seed))
      } catch (error) {
        if (!(error instanceof AppError)) throw error
        failure ??= error
      }
    }
    if (lists.length === 0 && failure) throw failure
    const skip = new Set([...seeds, ...owned([...new Set(lists.flat().map((r) => r.id))])])
    return mergeRecommendations(lists, skip)
  }

  const moviesLike = async (tmdbId: number): Promise<MovieHit[]> =>
    listedMovies((await recommendationsOf<RawMovieResult>('movie', tmdbId)).filter((r) => r.id !== tmdbId).slice(0, RECOMMENDED_LIMIT))

  const showsLike = async (tmdbId: number): Promise<ShowHit[]> =>
    listedShows((await recommendationsOf<RawShowResult>('tv', tmdbId)).filter((r) => r.id !== tmdbId).slice(0, RECOMMENDED_LIMIT))

  async function recommendedMovies(): Promise<Recommended<MovieHit>> {
    const seeds = latestDownloads('movie')
    const picked = seeds.length ? await likeSeeds<RawMovieResult>('movie', seeds, downloadedMovies) : []
    if (picked.length) return { basis: 'history', items: await listedMovies(picked) }
    const page = await api<RawPage<RawMovieResult>>('/trending/movie/week', {}, TTL.recommended)
    return { basis: 'popular', items: await listedMovies((page.results ?? []).slice(0, RECOMMENDED_LIMIT)) }
  }

  async function recommendedShows(): Promise<Recommended<ShowHit>> {
    const seeds = latestDownloads('episode')
    const picked = seeds.length ? await likeSeeds<RawShowResult>('tv', seeds, showsWithDownloads) : []
    if (picked.length) return { basis: 'history', items: await listedShows(picked) }
    const page = await api<RawPage<RawShowResult>>('/trending/tv/week', {}, TTL.recommended)
    return { basis: 'popular', items: await listedShows((page.results ?? []).slice(0, RECOMMENDED_LIMIT)) }
  }

  /** Same call (so the same cached answer) the details page makes: gives the app-language title. */
  async function uiTitle(kind: 'movie' | 'show', tmdbId: number): Promise<string | undefined> {
    try {
      if (kind === 'movie') return (await api<RawMovie>(`/movie/${tmdbId}`, { append_to_response: 'credits' }, TTL.details)).title
      return (await showCore(tmdbId)).name
    } catch (error) {
      if (error instanceof AppError) return undefined
      throw error
    }
  }

  /** The one English answer externalIds and namesakeYears share (so the same cached ask). */
  const IDS_EXTRAS: Record<'movie' | 'show', string> = { movie: 'external_ids,release_dates,alternative_titles', show: 'external_ids,alternative_titles' }

  async function externalIds(kind: 'movie' | 'show', tmdbId: number) {
    const path = kind === 'movie' ? `/movie/${tmdbId}` : `/tv/${tmdbId}`
    const [raw, ui] = await Promise.all([api<RawMovie & RawShow>(path, { append_to_response: IDS_EXTRAS[kind] }, TTL.details, 'en'), uiTitle(kind, tmdbId)])
    const ids = raw.external_ids
    const titles = namesOf(ui, kind === 'movie' ? raw.original_title : raw.original_name, kind === 'movie' ? raw.title : raw.name)
    const listed = (kind === 'movie' ? raw.alternative_titles?.titles : raw.alternative_titles?.results) ?? []
    const otherTitles = [...new Set(listed.map((t) => t.title?.trim() ?? ''))].filter((t) => t !== '' && !titles.includes(t))
    return {
      imdbId: ids?.imdb_id || raw.imdb_id || null,
      tvdbId: ids?.tvdb_id ?? null,
      titles,
      otherTitles,
      releaseYears: kind === 'movie' ? releaseYears(raw) : []
    }
  }

  async function namesakeYears(tmdbId: number): Promise<number[]> {
    try {
      // The same English answer externalIds reads, so no extra ask for it.
      const raw = await api<RawMovie>(`/movie/${tmdbId}`, { append_to_response: IDS_EXTRAS.movie }, TTL.details, 'en')
      const names = new Set([raw.title, raw.original_title].filter((t): t is string => !!t).map(sameName))
      if (!raw.title || names.size === 0) return []
      const page = await api<RawPage<RawMovieResult>>('/search/movie', { query: raw.title, include_adult: 'false' }, TTL.search, 'en')
      const years = new Set<number>()
      for (const hit of page.results ?? []) {
        if (hit.id === tmdbId || ![hit.title, hit.original_title].some((t) => !!t && names.has(sameName(t)))) continue
        const year = Number(yearOf(dateOrNull(hit.release_date)))
        if (year) years.add(year)
      }
      return [...years].sort((a, b) => a - b)
    } catch (error) {
      if (error instanceof AppError) return []
      throw error
    }
  }

  async function asianSeries(query: string): Promise<{ name: string; original: string }[]> {
    const page = await api<RawPage<{ name?: string; original_name?: string; original_language?: string }>>('/search/tv', { query, include_adult: 'false' }, TTL.search)
    return (page.results ?? []).flatMap(({ name, original_name: original, original_language: spoken }) =>
      name && original && ['ja', 'ko', 'zh'].includes(spoken ?? '') ? { name, original } : []
    )
  }

  return {
    searchMovies,
    movieDetails,
    searchShows,
    showDetails,
    personCredits,
    moviesByGenre,
    showsByGenre,
    recommendedMovies,
    recommendedShows,
    moviesLike,
    showsLike,
    externalIds,
    originalPoster,
    namesakeYears,
    asianSeries
  }
}
