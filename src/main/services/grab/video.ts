// Movies and TV: what to ask the indexers for each target, which copies count as "this thing",
// and what to enqueue (SPEC TV Shows — what Auto grabs).
import { AppError } from '@shared/errors'
import { resolveLanguageRequest } from '@shared/tracks'
import type { AudioLanguage, ConfirmCopy, ContentKind, Episode, FilmVersion, GrabTarget, LanguageRequest, ReleaseList, RowFit, Season } from '@shared/types'
import type { ChosenRelease, EnqueueItem, EnqueueRequest } from '../downloads/types'
import type { IndexerQuery, RawRelease } from '../indexers'
import { videoContent } from '../indexers/content'
import type { ParsedTitle } from '../releases'
import { episodeKey } from './history'
import { coversEpisode, holdsSeasonPart, isMovieCopy, isShowPack } from './match'
import { subtitlesLacking, subtitlesOf } from './languages'
import { bestPlan, decidePlan, downloadsOf, type Option, type Plan } from './plans'
import { askedLanguages, chosenTorrent, mergeReleases, rankCandidates, releaseKey, searchAndRank, searchGroup, type Gather } from './search'
import type { AutoAsk, AutoFormat, AutoResult, Candidate, Kit, Ranking } from './types'
import { decideUnsure } from './unsure'
import { versionsOf } from './versions'

const pad = (n: number): string => String(n).padStart(2, '0')
const yearOf = (text: string): number | null => {
  const m = /^(\d{4})/.exec(text)
  return m ? Number(m[1]) : null
}
const unique = (titles: (string | null | undefined)[]): string[] => [
  ...new Set(titles.filter((t): t is string => !!t && t.trim() !== ''))
]

export interface MovieInfo {
  tmdbId: number
  title: string
  /** The shown title, then the app-language, original and English ones: copies are named after any of them. */
  titles: string[]
  /** `titles` plus every other name TMDB lists (romanized original, dub titles): what a copy's name is checked against. Never asked of the sites. */
  copyNames: string[]
  /** Up to ALT_TITLES_MAX of TMDB's other names, asked of the sites only when the `titles` find nothing Auto may take. */
  altTitles: string[]
  year: number | null
  /** The other years it came out somewhere (a premiere and the opening can be years apart): copies may be named after any of them. */
  knownYears: number[]
  /** Release years of other films of the same title: a copy named after one of them is that film. */
  namesakeYears: number[]
  runtime: number | null
  /** Language it was made in (ISO 639-1), for "Original version" audio. */
  originalLanguage: string | null
  /** What it is for the sites that specialise in one kind of thing (Japanese animation: 'anime'). */
  content: ContentKind[]
  imdbId: string | null
  releaseDate: string | null
  notOut: boolean
  /** `babi-img://` poster, for the Downloads row. */
  posterUrl: string | null
}

export async function loadMovie(kit: Kit, tmdbId: number): Promise<MovieInfo> {
  const [d, ids, namesakeYears] = await Promise.all([
    kit.services.tmdb.movieDetails(tmdbId),
    kit.services.tmdb.externalIds('movie', tmdbId),
    kit.services.tmdb.namesakeYears(tmdbId)
  ])
  const year = yearOf(d.year)
  return {
    tmdbId,
    title: d.title,
    titles: unique([d.title, ...ids.titles]),
    copyNames: unique([d.title, ...ids.titles, ...ids.otherTitles]),
    altTitles: altTitlesToAsk(unique([d.title, ...ids.titles]), ids.otherTitles),
    year,
    knownYears: ids.releaseYears.filter((y) => y !== year),
    namesakeYears,
    runtime: d.runtimeMin,
    originalLanguage: d.originalLanguage,
    content: videoContent(d.genres, d.originalLanguage),
    imdbId: ids.imdbId,
    releaseDate: d.releaseDate,
    notOut: d.notOut,
    posterUrl: await rowPoster(kit, 'movie', d)
  }
}

/**
 * How many of TMDB's other names a film's second wave asks for. A film can have ~30 (Dragon Ball Z: Bojack
 * Unbound lists 28: dub titles per country, romanizations, scripts). Each one is a request to every text site,
 * one after the other at each site's pace, all inside SEARCH_BUDGET_MS: 5 leaves the wave within the budget
 * and still covers the names copies are really filed under (the romanized original and the main dub titles,
 * which TMDB lists first). SPEC › Movies › What Auto asks for.
 */
export const ALT_TITLES_MAX = 5

/** A title's comparable form: no case, accents or punctuation ("Butchigiri no Sugoi Yatsu!!" = "butchigiri no sugoi yatsu"). */
const comparable = (title: string): string =>
  title
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()

/**
 * The other names worth a second wave: not a spelling of one already asked, once each, names in Latin letters
 * first (the sites file copies under those), otherwise TMDB's order; at most ALT_TITLES_MAX.
 */
export function altTitlesToAsk(asked: readonly string[], others: readonly string[]): string[] {
  const seen = new Set(asked.map(comparable))
  const fresh: string[] = []
  for (const title of others) {
    const key = comparable(title)
    if (key === '' || seen.has(key)) continue
    seen.add(key)
    fresh.push(title)
  }
  const latin = (t: string): boolean => /\p{Script=Latin}/u.test(t) && !/[^\p{Script=Latin}\p{Script=Common}\p{M}]/u.test(t)
  return [...fresh.filter(latin), ...fresh.filter((t) => !latin(t))].slice(0, ALT_TITLES_MAX)
}

export interface ShowInfo {
  tmdbId: number
  title: string
  titles: string[]
  /** `titles` plus every other name TMDB lists: what a copy's name is checked against. Never asked of the sites. */
  copyNames: string[]
  year: number | null
  /** Typical episode length, for the size limits. */
  runtime: number | null
  originalLanguage: string | null
  /** What it is for the sites that specialise in one kind of thing (Japanese animation: 'anime'). */
  content: ContentKind[]
  imdbId: string | null
  /** Season 0 excluded. */
  seasons: Season[]
  /** `babi-img://` poster, for the Downloads row. */
  posterUrl: string | null
}

export async function loadShow(kit: Kit, tmdbId: number): Promise<ShowInfo> {
  const [d, ids] = await Promise.all([kit.services.tmdb.showDetails(tmdbId), kit.services.tmdb.externalIds('show', tmdbId)])
  return {
    tmdbId,
    title: d.title,
    titles: unique([d.title, ...ids.titles]),
    copyNames: unique([d.title, ...ids.titles, ...ids.otherTitles]),
    year: yearOf(d.year),
    runtime: d.runtimeMin,
    originalLanguage: d.originalLanguage,
    content: videoContent(d.genres, d.originalLanguage),
    imdbId: ids.imdbId,
    seasons: d.seasons,
    posterUrl: await rowPoster(kit, 'show', d)
  }
}

/** The poster the screens end up showing (the original-language one when the hit names one), for the Downloads row. */
async function rowPoster(kit: Kit, kind: 'movie' | 'show', d: { tmdbId: number; posterUrl: string | null; posterLanguage: string | null }): Promise<string | null> {
  if (!d.posterLanguage) return d.posterUrl
  return (await kit.services.tmdb.originalPoster(kind, d.tmdbId, d.posterLanguage)) ?? d.posterUrl
}

export function findSeason(show: ShowInfo, season: number): Season {
  const s = show.seasons.find((x) => x.number === season)
  if (!s) throw new AppError('NOT_FOUND', `${show.title} has no season ${season}`)
  return s
}

export function findEpisode(show: ShowInfo, season: number, episode: number): Episode {
  const e = findSeason(show, season).episodes.find((x) => x.number === episode)
  if (!e) throw new AppError('NOT_FOUND', `${show.title} has no episode ${season}x${episode}`)
  return e
}

/** Episodes that exist per season (the aired ones), for judging the size of a pack. */
export const seasonEpisodes = (show: ShowInfo): Record<number, number> =>
  Object.fromEntries(show.seasons.map((s) => [s.number, airedEpisodes(s).length]))

/** Season → aired episode → its minutes, for the episodes TMDB gives a length: a show may mix 4 and 50 minute episodes. */
const episodeMinutes = (show: ShowInfo): Record<number, Record<number, number>> =>
  Object.fromEntries(show.seasons.map((s) => [s.number, Object.fromEntries(airedEpisodes(s).flatMap((e) => (e.runtimeMin ? [[e.number, e.runtimeMin]] : [])))]))

export const airedEpisodes = (s: Season): Episode[] => s.episodes.filter((e) => e.aired)

/** Earliest air date among episodes, for "not out yet". */
export function firstAirDate(episodes: readonly Episode[]): string {
  const dates = episodes.map((e) => e.airDate).filter((d): d is string => !!d)
  return dates.sort()[0] ?? ''
}

// ── titles ────────────────────────────────────────────────────────────────

export const movieQueueTitle = (m: MovieInfo): string => (m.year ? `${m.title} (${m.year})` : m.title)
export const seasonTitle = (show: ShowInfo, season: number): string => `${show.title} — Season ${season}`
export const episodeTitle = (show: ShowInfo, season: number, episode: number): string =>
  `${show.title} — S${pad(season)}E${pad(episode)}`

// ── queries ───────────────────────────────────────────────────────────────

const movieQuery = (m: MovieInfo, text: string): IndexerQuery => ({
  media: 'movie',
  text,
  ...(m.imdbId ? { imdbId: m.imdbId } : {}),
  tmdbId: m.tmdbId,
  ...(m.content.length > 0 ? { content: m.content } : {})
})

/** Each title with the release year (sites match words, and the year keeps namesakes out). */
const movieQueries = (m: MovieInfo): IndexerQuery[] => m.titles.map((t) => movieQuery(m, m.year ? `${t} ${m.year}` : t))

/** The title alone, asked again of a site that had nothing for "title year" (its copies may name another year, or none). */
const movieBare = (m: MovieInfo): IndexerQuery | undefined => (m.year ? movieQuery(m, m.title) : undefined)

/** The other names, with the year like the main ones: asked only when the main ones found nothing Auto may take. */
const movieAltQueries = (m: MovieInfo): IndexerQuery[] => m.altTitles.map((t) => movieQuery(m, m.year ? `${t} ${m.year}` : t))

/**
 * How far copies' pages are read for what they speak (SPEC › What a copy speaks). The pages a site opens anyway are
 * always read (it costs no request), whatever language the person wants, so the Interactive list's language filter can
 * tell copies apart for any language. 'all' (YTS film pages too, one request per film) only for films not made in
 * English: there a copy that says nothing is often a dub.
 */
function pagesFor(originalLanguage: string | null): { audioFromPages: 'opened' | 'all' } {
  return { audioFromPages: originalLanguage !== null && originalLanguage !== 'en' ? 'all' : 'opened' }
}

const showQueries = (show: ShowInfo, suffix: string, extra: { season?: number; episode?: number }): IndexerQuery[] =>
  show.titles.map((t) => ({
    media: 'tv',
    text: `${t} ${suffix}`,
    ...(show.imdbId ? { imdbId: show.imdbId } : {}),
    tmdbId: show.tmdbId,
    ...(show.content.length > 0 ? { content: show.content } : {}),
    ...extra
  }))

const seasonQueries = (show: ShowInfo, season: number): IndexerQuery[] =>
  showQueries(show, `S${pad(season)}`, { season })
const episodeQueries = (show: ShowInfo, season: number, episode: number): IndexerQuery[] =>
  showQueries(show, `S${pad(season)}E${pad(episode)}`, { season, episode })
const seriesQueries = (show: ShowInfo): IndexerQuery[] => showQueries(show, 'complete', {})

// ── requests ──────────────────────────────────────────────────────────────

const movieItem = (m: MovieInfo): EnqueueItem => ({
  kind: 'movie',
  title: m.title,
  fileIndex: null,
  tmdbId: m.tmdbId,
  ...(m.year !== null ? { year: m.year } : {})
})

const episodeItem = (show: ShowInfo, e: Episode): EnqueueItem => ({
  kind: 'episode',
  title: e.title,
  fileIndex: null,
  tmdbId: show.tmdbId,
  season: e.season,
  episode: e.number,
  showTitle: show.title,
  ...(show.year !== null ? { showYear: show.year } : {})
})

/** What to queue for a copy: the languages asked for are kept on the row, the original put as the title's own when known. */
function request(
  kit: Kit,
  raw: RawRelease,
  media: 'movie' | 'tv',
  target: GrabTarget,
  title: string,
  items: EnqueueItem[],
  originalLanguage: string | null,
  languages: LanguageRequest
): EnqueueRequest {
  return {
    title,
    media,
    target,
    method: kit.settings().downloadMethod,
    release: chosenTorrent(raw),
    items,
    originalLanguage,
    languages: resolveLanguageRequest(languages, originalLanguage)
  }
}

const brief = (c: Candidate): ConfirmCopy => {
  const { qualityLabel, sizeBytes, trust, trustPips, codec, guessedCodec, languages, languageGuess, site } = c.row
  return { qualityLabel, sizeBytes, trust, trustPips, codec, guessedCodec, languages, languageGuess, site }
}

/**
 * Auto's pick from a ranking (see unsure.ts for the rules). A confirmed best copy is taken as is. An unsure one
 * follows `answer`; without one a person is asked (`ask` set, the best copy still returned so the caller knows what
 * would be queued). Every Auto run today answers to a person (the grab.auto call), hence `attended`.
 */
export function pickFrom(r: Ranking, answer: AutoFormat | undefined, attended = true): { candidate: Candidate | null; ask: AutoAsk | null } {
  const best = r.candidates.find((c) => c.row.id === r.bestId) ?? null
  if (!best) return { candidate: null, ask: null }
  const safe = r.candidates.find((c) => c.row.id === r.safeId) ?? null
  const decision = decideUnsure({ bestIsUnsure: best.askFirst, answer, attended })
  if (decision === 'confirmed') return { candidate: safe, ask: null }
  if (decision === 'best') return { candidate: best, ask: null }
  return { candidate: best, ask: { unsure: brief(best), confirmed: safe ? brief(safe) : null, more: 0 } }
}

/** How many next copies an Auto row carries: enough to get past a dead copy or two, not a crawl through every site's leftovers. */
const FALLBACKS = 4

/**
 * The copies Auto would take next, best first: usable ones only, and an unsure format (no format in its name) only
 * when the pick itself is one, so a fallback never quietly lands on what the person was not asked about.
 */
function nextCopies(copies: { key: string; askFirst: boolean; raw: RawRelease | null }[], taken: { key: string; askFirst: boolean }): ChosenRelease[] {
  return copies
    .filter((c) => c.raw !== null && c.key !== taken.key && (taken.askFirst || !c.askFirst))
    .slice(0, FALLBACKS)
    .map((c) => chosenTorrent(c.raw!))
}

/** How many closest copies Auto offers when nothing has every must-have spoken language. */
const CLOSEST = 3

/**
 * `attended`: false when nobody is there to answer (a fallback the queue asks for); see pickFrom. When nothing may be
 * taken and a person is there, the closest copy with the wanted sound rides along as `offer`, and the closest copies
 * that lack a must-have spoken language as `closest`: never queued without their yes. `subtitles`: the ones asked
 * for; when the pick's name says it carries others, a comparable copy (usable, same resolution) whose name states
 * them is taken instead, else the pick rides along as `lacking` for the person to say yes to.
 */
export const singleResult = (r: Ranking, format: AutoFormat | undefined, attended = true, subtitles: readonly AudioLanguage[] = []): AutoResult => {
  const { candidate, ask } = pickFrom(r, format, attended)
  if (!candidate) {
    const close = attended && !ask && r.nearMiss ? r.candidates.find((c) => c.row.id === r.nearMiss?.id) : undefined
    const closest = attended && !ask ? r.candidates.filter((c) => c.missing.length > 0).slice(0, CLOSEST) : []
    return {
      requests: [],
      ask,
      ...(close && r.nearMiss ? { offer: { copy: brief(close), nearMiss: r.nearMiss.nearMiss, request: close.request } } : {}),
      ...(closest.length > 0 ? { closest: closest.map((c) => ({ copy: brief(c), missing: c.missing, more: 0, requests: [c.request] })) } : {})
    }
  }
  const usable = r.candidates.filter((c) => c.ok && (candidate.askFirst || !c.askFirst))
  let taken = candidate
  const missing = !ask && attended && candidate.raw ? subtitlesLacking(candidate.raw.title, subtitles) : []
  if (missing.length > 0) {
    const withThem = usable.find((c) => {
      if (!c.raw || c.row.resolution !== candidate.row.resolution) return false
      const subs = subtitlesOf(c.raw.title)
      return subs.multi || missing.every((l) => subs.stated.includes(l))
    })
    if (!withThem) return { requests: [], ask: null, lacking: { copy: brief(candidate), missing, request: withFallbacks(r, candidate) } }
    taken = withThem
  }
  return { requests: [withFallbacks(r, taken)], ask }
}

/** A copy's request with the next copies Auto would try if it fails. */
export function withFallbacks(r: Ranking, taken: Candidate): EnqueueRequest {
  // A book's next copies may be Z-Library ones, which have no torrent: its ranking already set them.
  if (taken.request.media === 'book') return taken.request
  const keyed = r.candidates.filter((c) => c.ok).map((c) => ({ key: c.row.id, askFirst: c.askFirst, raw: c.raw ?? null }))
  const fallbacks = nextCopies(keyed, { key: taken.row.id, askFirst: taken.askFirst })
  return fallbacks.length > 0 ? { ...taken.request, fallbacks } : taken.request
}

// ── lists (Interactive) and best picks (Auto) share these ─────────────────

export function movieRanking(kit: Kit, m: MovieInfo, lazy: boolean, gather?: Gather, only?: string): Promise<Ranking> {
  const target: GrabTarget = { kind: 'movie', tmdbId: m.tmdbId }
  const bare = movieBare(m)
  return searchAndRank(
    kit,
    {
      target,
      groups: [movieQueries(m)],
      keep: (raw) => isMovieCopy(kit.parseTitle(raw.title), m.copyNames, { main: m.year, known: m.knownYears, others: m.namesakeYears }),
      runtimeMinutes: m.runtime,
      originalLanguage: m.originalLanguage,
      ...(m.year ? { years: { main: m.year, known: m.knownYears } } : {}),
      ...(bare ? { bare } : {}),
      ...(m.altTitles.length > 0 ? { second: movieAltQueries(m) } : {}),
      ...pagesFor(m.originalLanguage),
      lazy,
      ...(gather ? { gather } : {}),
      ...(only === undefined ? {} : { only })
    },
    (raw) => request(kit, raw, 'movie', target, movieQueueTitle(m), [movieItem(m)], m.originalLanguage, askedLanguages(kit, gather))
  )
}

/**
 * The episode's own copies and the packs that hold it, weighed by their score alone: Auto takes the first, a pack
 * included (only the episode's file is fetched from it). Both groups are always asked, so the two kinds meet.
 */
export function episodeRanking(kit: Kit, show: ShowInfo, ep: Episode, gather?: Gather, only?: string): Promise<Ranking> {
  const target: GrabTarget = { kind: 'episode', tmdbId: show.tmdbId, season: ep.season, episode: ep.number }
  return searchAndRank(
    kit,
    {
      target,
      groups: [episodeQueries(show, ep.season, ep.number), seasonQueries(show, ep.season)],
      keep: (raw) => coversEpisode(kit.parseTitle(raw.title), show.copyNames, ep.season, ep.number),
      runtimeMinutes: show.runtime,
      originalLanguage: show.originalLanguage,
      seasonEpisodes: seasonEpisodes(show),
      episodeMinutes: episodeMinutes(show),
      ...pagesFor(show.originalLanguage),
      lazy: false,
      ...(gather ? { gather } : {}),
      ...(only === undefined ? {} : { only })
    },
    (raw) => request(kit, raw, 'tv', target, episodeTitle(show, ep.season, ep.number), [episodeItem(show, ep)], show.originalLanguage, askedLanguages(kit, gather))
  )
}

/**
 * The list for a season: its packs, bigger packs that hold it, and copies of its single episodes. A pack is asked
 * for the `wanted` episodes, a single-episode copy for its own episodes only.
 */
export function seasonRanking(kit: Kit, show: ShowInfo, season: number, wanted: Episode[], gather?: Gather, only?: string): Promise<Ranking> {
  const target: GrabTarget = { kind: 'season', tmdbId: show.tmdbId, season }
  const own = (p: ParsedTitle): Episode[] => {
    const episodes = p.episodes ?? []
    return episodes.length === 0 ? wanted : wanted.filter((e) => episodes.includes(e.number))
  }
  return searchAndRank(
    kit,
    {
      target,
      groups: [seasonQueries(show, season)],
      keep: (raw) => {
        const p = kit.parseTitle(raw.title)
        return holdsSeasonPart(p, show.copyNames, season) && own(p).length > 0
      },
      runtimeMinutes: show.runtime,
      originalLanguage: show.originalLanguage,
      seasonEpisodes: seasonEpisodes(show),
      episodeMinutes: episodeMinutes(show),
      ...pagesFor(show.originalLanguage),
      lazy: false,
      ...(gather ? { gather } : {}),
      ...(only === undefined ? {} : { only })
    },
    (raw) => planRequest(kit, show, raw, own(kit.parseTitle(raw.title)), askedLanguages(kit, gather))
  )
}

/** The list for a whole show: packs of several seasons or the complete series, and single-season packs (asked for that season's episodes). */
export function showRanking(kit: Kit, show: ShowInfo, wanted: Episode[], gather?: Gather, only?: string): Promise<Ranking> {
  const target: GrabTarget = { kind: 'show', tmdbId: show.tmdbId }
  const own = (p: ParsedTitle): Episode[] => {
    const seasons = p.seasons ?? []
    return seasons.length === 0 ? wanted : wanted.filter((e) => seasons.includes(e.season))
  }
  return searchAndRank(
    kit,
    {
      target,
      groups: [seriesQueries(show)],
      keep: (raw) => {
        const p = kit.parseTitle(raw.title)
        return isShowPack(p, show.copyNames) && own(p).length > 0
      },
      runtimeMinutes: show.runtime,
      originalLanguage: show.originalLanguage,
      seasonEpisodes: seasonEpisodes(show),
      episodeMinutes: episodeMinutes(show),
      ...pagesFor(show.originalLanguage),
      lazy: false,
      ...(gather ? { gather } : {}),
      ...(only === undefined ? {} : { only })
    },
    (raw) => planRequest(kit, show, raw, own(kit.parseTitle(raw.title)), askedLanguages(kit, gather))
  )
}

/**
 * How a copy relates to what a TV list was asked for (SPEC › Interactive list — plain rows). A pack listed for one
 * episode says what that episode weighs: the pack's size shared out over the episodes its seasons hold.
 */
export function fitOf(p: ParsedTitle, target: GrabTarget, sizeBytes: number | null, perSeason: Readonly<Record<number, number>> | undefined): RowFit {
  const seasons = p.seasons ?? []
  const episodes = p.episodes ?? []
  const holds: RowFit['holds'] = episodes.length > 0 ? 'episode' : seasons.length === 1 ? 'seasonPack' : 'biggerPack'
  const exact = target.kind === 'episode' ? holds === 'episode' : target.kind === 'season' ? holds === 'seasonPack' : holds === 'biggerPack'
  let episodeBytes: number | null = null
  if (target.kind === 'episode' && holds !== 'episode' && sizeBytes !== null && perSeason) {
    const counts = (seasons.length > 0 ? seasons : Object.keys(perSeason).map(Number)).map((s) => perSeason[s])
    const total = counts.every((n) => n !== undefined) ? counts.reduce<number>((sum, n) => sum + (n ?? 0), 0) : 0
    if (total > 0) episodeBytes = Math.round(sizeBytes / total)
  }
  return { exact, holds, seasons, episodes, episodeBytes }
}

/**
 * A list's rows and its Best match. A TV list mixes every kind of copy (an episode's own copies and the packs that
 * hold it, …): each row says how it fits, and Best match is the best of all of them.
 */
export function listRows(kit: Kit, target: GrabTarget, ranking: Ranking): Pick<ReleaseList, 'rows' | 'bestId'> {
  if (target.kind !== 'episode' && target.kind !== 'season' && target.kind !== 'show') {
    return { rows: ranking.candidates.map((c) => c.row), bestId: ranking.bestId }
  }
  const bestId = ranking.candidates.find((c) => c.ok)?.row.id ?? null
  return {
    rows: ranking.candidates.map((c) => ({ ...c.row, best: c.row.id === bestId, fit: fitOf(kit.parseTitle(c.row.rawName), target, c.row.sizeBytes, ranking.seasonEpisodes) })),
    bestId
  }
}

// ── Auto for a season or a show: whole plans (plans.ts) ───────────────────

type Asker = (queries: readonly IndexerQuery[]) => Promise<RawRelease[]>

/**
 * Asks the sites for Auto, keeping what they said in `gather`. A rerun for one site (`only`: its check passed)
 * gets that site's copies together with everything gathered before, as if it had answered in time.
 */
function asker(kit: Kit, gather: Gather | undefined, only: string | undefined): Asker {
  return async (queries) => {
    const found = await searchGroup(kit, queries, { ...(gather ? { gather } : {}), ...(only === undefined ? {} : { only }) })
    if (!gather) return found
    gather.pool = mergeReleases(gather.pool, found)
    // A rerun for one site, or a settled gather (nothing asked again): the whole pool, as if every site had just answered.
    return only === undefined && !gather.settled ? found : gather.pool
  }
}

/** Per episode key, the copies that could bring it, best first: `ok` ones Auto may take, `near` ones that lack only a must-have spoken language. */
interface SeasonOptions {
  ok: Map<string, Option<Candidate>[]>
  near: Map<string, Option<Candidate>[]>
}

/**
 * Adds to `into` what could bring each wanted episode of one season: every usable copy that holds it, ranked for
 * that episode (a pack's size per episode against the episode's own copies), best first; and apart, the copies
 * that would do but for a must-have spoken language. An episode nothing in `pool` holds is searched on its own.
 */
async function addSeasonOptions(
  kit: Kit,
  show: ShowInfo,
  season: Season,
  wanted: Episode[],
  pool: RawRelease[],
  ask: Asker,
  into: SeasonOptions,
  languages: LanguageRequest,
  version: FilmVersion | undefined
): Promise<void> {
  for (const ep of wanted) {
    const covers = (r: RawRelease): boolean => coversEpisode(kit.parseTitle(r.title), show.copyNames, season.number, ep.number)
    let releases = pool.filter(covers)
    if (releases.length === 0) releases = (await ask(episodeQueries(show, season.number, ep.number))).filter(covers)
    const target: GrabTarget = { kind: 'episode', tmdbId: show.tmdbId, season: season.number, episode: ep.number }
    const ranking = rankCandidates(
      kit,
      { target, releases, runtimeMinutes: show.runtime, originalLanguage: show.originalLanguage, seasonEpisodes: seasonEpisodes(show), episodeMinutes: episodeMinutes(show), languages, ...(version ? { version } : {}) },
      (raw) => request(kit, raw, 'tv', target, episodeTitle(show, season.number, ep.number), [episodeItem(show, ep)], show.originalLanguage, languages)
    )
    const key = episodeKey(season.number, ep.number)
    const optionsWhere = (keep: (c: Candidate) => boolean): Option<Candidate>[] =>
      ranking.candidates.flatMap((c) => (keep(c) && c.raw ? [{ key: releaseKey(c.raw), score: c.score, askFirst: c.askFirst, copy: c }] : []))
    into.ok.set(key, optionsWhere((c) => c.ok))
    into.near.set(key, optionsWhere((c) => c.missing.length > 0))
  }
}

/** One copy asked for some episodes: one episode, part of one season, or episodes of several seasons. */
function planRequest(kit: Kit, show: ShowInfo, raw: RawRelease, episodes: Episode[], languages: LanguageRequest): EnqueueRequest {
  const items = episodes.map((e) => episodeItem(show, e))
  const first = episodes[0]
  if (first && episodes.length === 1) {
    return request(kit, raw, 'tv', { kind: 'episode', tmdbId: show.tmdbId, season: first.season, episode: first.number }, episodeTitle(show, first.season, first.number), items, show.originalLanguage, languages)
  }
  if (first && episodes.every((e) => e.season === first.season)) {
    return request(kit, raw, 'tv', { kind: 'season', tmdbId: show.tmdbId, season: first.season }, seasonTitle(show, first.season), items, show.originalLanguage, languages)
  }
  return request(kit, raw, 'tv', { kind: 'show', tmdbId: show.tmdbId }, `${show.title} — All seasons`, items, show.originalLanguage, languages)
}

/**
 * Auto's requests for the plan it takes: each copy once, asked for just the wanted episodes it brings. When no copy
 * Auto may take brings any episode, the best plan among the copies that lack only a must-have spoken language rides
 * along as the one closest offer: never queued without the person's yes.
 */
function planResult(
  kit: Kit,
  show: ShowInfo,
  wanted: Episode[],
  options: SeasonOptions,
  format: AutoFormat | undefined,
  languages: LanguageRequest,
  groups?: string[][]
): AutoResult {
  const byKey = new Map(wanted.map((e) => [episodeKey(e.season, e.number), e]))
  const keys = [...byKey.keys()]
  const requestsOf = (plan: Plan<Candidate>, from: Map<string, Option<Candidate>[]>): EnqueueRequest[] =>
    downloadsOf(plan, keys).flatMap(({ copy, episodes }) => {
      if (!copy.raw) return []
      const request = planRequest(kit, show, copy.raw, episodes.map((k) => byKey.get(k)!), languages)
      // The next copies are those that hold every one of these episodes too, in the first episode's order.
      const holders = episodes.map((k) => new Set((from.get(k) ?? []).map((o) => o.key)))
      const shared = (from.get(episodes[0]!) ?? []).filter((o) => holders.every((h) => h.has(o.key)))
      const taken = { key: releaseKey(copy.raw), askFirst: copy.askFirst }
      const fallbacks = nextCopies(shared.map((o) => ({ key: o.key, askFirst: o.askFirst, raw: o.copy.raw ?? null })), taken)
      return [fallbacks.length > 0 ? { ...request, fallbacks } : request]
    })
  const { plan, ask } = decidePlan(keys, options.ok, format, groups)
  if (plan || ask) {
    const versions = versionsOf([...options.ok.values()].flatMap((list) => list.map((o) => o.copy)), format)
    return { requests: plan ? requestsOf(plan, options.ok) : [], ask: ask ? { unsure: brief(ask.unsure), confirmed: ask.confirmed ? brief(ask.confirmed) : null, more: ask.more } : null, versions }
  }
  const near = bestPlan(keys, options.near, groups)
  if (!near) return { requests: [], ask: null }
  const copies = downloadsOf(near, keys).map((d) => d.copy)
  const missing = [...new Set(copies.flatMap((c) => c.missing))]
  return { requests: [], ask: null, closest: [{ copy: brief(copies[0]!), missing, more: copies.length - 1, requests: requestsOf(near, options.near) }] }
}

/**
 * Auto for one season (SPEC TV Shows): the best of a season pack, a bigger pack (only this season's files) and a
 * mix of copies per episode, weighed as whole plans (plans.ts). Returns no request when nothing fits.
 */
export async function autoSeason(kit: Kit, show: ShowInfo, season: Season, wanted: Episode[], gather?: Gather, format?: AutoFormat, only?: string): Promise<AutoResult> {
  if (wanted.length === 0) return { requests: [], ask: null }
  const ask = asker(kit, gather, only)
  const languages = askedLanguages(kit, gather)
  const options: SeasonOptions = { ok: new Map(), near: new Map() }
  await addSeasonOptions(kit, show, season, wanted, await ask(seasonQueries(show, season.number)), ask, options, languages, gather?.version)
  return planResult(kit, show, wanted, options, format, languages)
}

/**
 * Auto for a whole show: the best of a complete or multi-season pack, each season decided on its own (as
 * `autoSeason`) and put together, and a mix across the show. The "complete" search runs once; its copies count
 * in every season.
 */
export async function autoShow(kit: Kit, show: ShowInfo, wantedIn: (season: Season) => Episode[], gather?: Gather, format?: AutoFormat, only?: string): Promise<AutoResult> {
  const seasons = [...show.seasons]
    .sort((x, y) => x.number - y.number)
    .map((season) => ({ season, wanted: wantedIn(season) }))
    .filter((s) => s.wanted.length > 0)
  if (seasons.length === 0) return { requests: [], ask: null }
  const ask = asker(kit, gather, only)
  const languages = askedLanguages(kit, gather)
  const series = await ask(seriesQueries(show))
  const options: SeasonOptions = { ok: new Map(), near: new Map() }
  for (const { season, wanted } of seasons) {
    const pool = mergeReleases(series, await ask(seasonQueries(show, season.number)))
    await addSeasonOptions(kit, show, season, wanted, pool, ask, options, languages, gather?.version)
  }
  const groups = seasons.map((s) => s.wanted.map((e) => episodeKey(e.season, e.number)))
  return planResult(kit, show, seasons.flatMap((s) => s.wanted), options, format, languages, groups)
}
