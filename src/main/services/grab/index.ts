// Auto and Interactive (slice: grab). Builds indexer queries from TMDB / music data, ranks,
// asks "get it again?" / "only the missing N", hands the choice to the downloads queue.
// Caches each releases.list result in memory for 30 minutes so grab.pick can find the row.
import { randomUUID } from 'node:crypto'
import type { EventMap } from '@shared/ipc/events'
import { targetKey, ytmAlbumId } from '@shared/downloadTargets'
import { AppError } from '@shared/errors'
import { normalLanguage, resolveLanguageRequest } from '@shared/tracks'
import type { AlbumAlternatives, AlbumView, AudioLanguage, AutoLanguages, CopiesPlan, DecidedCopy, FilmVersion, FoundEdition, GrabChoice, GrabDecision, GrabFormat, GrabOutcome, GrabPrompt, GrabTarget, LanguageRequest, ListWants, NearMiss, OutsideLimits, OutsidePlan, ReleaseJoin, ReleaseList } from '@shared/types'
import type { ServiceDeps } from '../deps'
import type { EnqueueRequest, MusicFallbackAnswer, MusicFallbackRequest } from '../downloads/types'
import { parseTitle, rank } from '../releases'
import { autoSeries, bookCtx, bookRanking, lookForEditions, seriesRanking, zlibraryCopies, type EditionsLook } from './books'
import { createListCache } from './cache'
import { AUTO_WAIT_MS, askedLanguages, countSites, newGather, type Gather } from './search'
import { sameRequest, unlikelyLanguages } from './languages'
import { createHistory, episodeKey } from './history'
import { answerFor } from './unsure'
import { albumCtx, autoAlbum, loadSong, musicRanking, songCtx, torrentRanking, youtubeCandidate, ytmSongCtx, type MusicCtx } from './music'
import { findAvailable, scoreAlternatives } from './alternatives'
import type { AutoResult, GrabDeps, GrabOptions, Kit, Ranking } from './types'
import { versionsOf } from './versions'
import {
  airedEpisodes,
  autoSeason,
  autoShow,
  episodeRanking,
  episodeTitle,
  findEpisode,
  findSeason,
  firstAirDate,
  listRows,
  loadMovie,
  loadShow,
  movieRanking,
  seasonRanking,
  seasonTitle,
  showRanking,
  singleResult,
  withFallbacks
} from './video'

/** How long Auto's copies wait for the answer to its question (the window may sit on screen a while). */
export const ASKED_TTL_MS = 10 * 60 * 1000
/** How long the editions found wait for the catalog to say which book numbers are one printing. */
const PRINTINGS_PATIENCE_MS = 6000

export type { GrabDeps, GrabOptions } from './types'

export interface GrabService {
  /** `languages`: what this list is for (the person's answer to the languages question); absent = the saved languages. */
  list(target: GrabTarget, languages?: LanguageRequest): Promise<ReleaseList>
  /**
   * A site left out of `list` while its check waited for a person has passed it: searches just
   * that site again, merges its copies into the list (re-ranked, rows keep their ids) and returns it.
   */
  join(target: GrabTarget, site: string): Promise<ReleaseJoin>
  /**
   * The Interactive filters changed: ranks the copies the list already holds for `wants` (no new search; rows keep
   * their ids) and returns it. Later joins rank for them too. Fails NOT_FOUND when the list is gone.
   */
  rerank(target: GrabTarget, wants: ListWants): Promise<ReleaseList>
  /**
   * `vpnAccepted`: the person was warned that a direct torrent would show their address and chose to go on;
   * without it a direct torrent grab answers needsVpnConfirm when no VPN is seen.
   * `format` answers a needsConfirm: take the best copy even though its format is unsure, or the best confirmed one.
   * `take` answers a needsNearMiss, needsClosest or needsSubtitles: queue the copy offered under that id, with no new search.
   * `languages`: the languages asked for this grab (Auto's languages question); absent = the saved languages.
   * `anyway`: go on with a search an unlikelyLanguages warned about.
   * `version` answers a needsVersion: Auto picks among the copies of that version only, fallbacks included.
   * `edition`: a book in this edition only, fallbacks included (an id `editions` gave); absent = the best copy of any.
   */
  auto(target: GrabTarget, choice?: GrabChoice, vpnAccepted?: boolean, format?: GrabFormat, take?: string, languages?: LanguageRequest, anyway?: boolean, version?: FilmVersion, edition?: string): Promise<GrabOutcome>
  /**
   * Auto's own decision for `target`, with nothing queued (SPEC "Quality for Auto › Auto's decision without a
   * download"): the same searches, wait for checks and pick as `auto`, answering `picked` with the copies it would
   * queue, or the question or "no good match" `auto` would answer. Keeps nothing for a later answer, never warns
   * about the VPN, and leaves what a real Auto kept alone.
   */
  decide(target: GrabTarget, choice?: GrabChoice, format?: GrabFormat, languages?: LanguageRequest, anyway?: boolean, version?: FilmVersion, edition?: string): Promise<GrabDecision>
  /**
   * One book or one volume, in the target's language: the editions with a copy Auto could take, the one with the best
   * copy first. An audiobook's are its readings, from the torrent sites. Empty for anything else, and when the sites
   * do not answer.
   */
  editions(target: GrabTarget): Promise<FoundEdition[]>
  /** Video: what the languages window before Auto starts from (the saved languages, and the show's last ones when they differ). */
  languages(target: GrabTarget): Promise<AutoLanguages>
  pick(target: GrabTarget, releaseId: string, vpnAccepted?: boolean): Promise<GrabOutcome>
  /**
   * The queue's way out when a YouTube Music row fails (SPEC "Music — when YouTube Music fails"): the best torrent
   * copy of the songs still missing, on the user's download method, picked as Auto would with nobody there to ask.
   */
  musicFallback(request: MusicFallbackRequest): Promise<MusicFallbackAnswer>
  /**
   * Auto found no whole copy of this album: the artist's other albums holding at least half its songs that Auto can
   * get, torrent first (sent as they are confirmed on grab.albumAlternativesProgress). Never fails: out of reach is
   * an empty list with a reason.
   */
  albumAlternatives(albumId: string): Promise<AlbumAlternatives>
}

type Mode = 'missing' | 'all'

/** What the service needs to know about one target before and while grabbing it. */
interface Plan {
  /** "Dune: Part Two", "The Bear — Season 3", "Numb". */
  title: string
  /** Poster or cover the Downloads row shows (`babi-img://`), or null. */
  artwork: string | null
  /** Release date when the target is not out yet. */
  notOut: string | null
  /** Movies and TV: the language it was made in (TMDB; null = it does not say). Absent for music, which has no filters. */
  originalLanguage?: string | null
  /** Items marked downloaded and items that exist, for "Only the missing N". */
  have: number
  total: number
  /** null = a single item (movie, episode, song, book): the plain "get it again?" question. */
  unit: 'episodes' | 'songs' | 'volumes' | null
  /** Every copy found, for Interactive. With `only`, asks just that site and adds to what `gather` holds. */
  list(gather: Gather, only?: string): Promise<Ranking>
  /** Auto's requests; empty = no good match. `gather` learns which sites were left out waiting. With `only`, asks just that site and ranks its copies together with what `gather` holds. */
  auto(mode: Mode, gather: Gather, format: GrabFormat | undefined, only?: string): Promise<AutoResult>
}

/** Only the missing items, unless nothing is missing (then there is nothing to skip). */
function wantedFor<T>(all: T[], isDone: (t: T) => boolean, mode: Mode): T[] {
  if (mode === 'all') return all
  const missing = all.filter((t) => !isDone(t))
  return missing.length > 0 ? missing : all
}

/** "1.6 GB": a size for the log. */
const gb = (bytes: number | null): string => (bytes === null ? 'size unknown' : `${(bytes / 1024 ** 3).toFixed(1)} GB`)

/** What a near miss misses on, for the log. */
function describeNearMiss(n: NearMiss): string {
  const parts = [`has ${n.language}`]
  if (n.fewSharers) parts.push('few sharers')
  if (n.tooBig) parts.push('above the size window')
  if (n.extraLanguages.length > 0) parts.push(`also ${n.extraLanguages.join(', ')}`)
  return parts.join(', ')
}

/** Which limits an offered copy misses, for the log. */
function describeOutside(o: OutsideLimits): string {
  const parts: string[] = []
  if (o.resolution === 'other') parts.push(`not ${o.wanted}`)
  if (o.resolution === 'unstated') parts.push('no resolution stated')
  if (o.tooBig) parts.push('above the size window')
  if (o.formatUnstated) parts.push('no format stated')
  return parts.join(', ')
}

/** How many wanted episodes an offer leaves out, for the log. */
const describeLeft = (left: number): string[] => (left > 0 ? [`${left} episodes left with no copy`] : [])

/** What several offered copies come to, for the log. */
const describeCopies = (p: CopiesPlan): string[] => [`${p.copies} copies`, `${p.unsized > 0 ? 'at least' : 'about'} ${gb(p.bytes)}`, ...describeLeft(p.left)]

/** What several offered copies come to and which limits they miss, for the log. */
function describePlan(p: OutsidePlan): string {
  const parts = [
    ...describeCopies(p),
    `${p.pictures.map((x) => `${x.copies} ${x.resolution ?? 'with no resolution stated'}`).join(', ')} for ${p.wanted}`
  ]
  if (p.tooBig > 0) parts.push(`${p.tooBig} above the size window`)
  if (p.formatUnstated > 0) parts.push(`${p.formatUnstated} with no format stated`)
  return parts.join(', ')
}

/** One copy Auto would queue, as grab.decide reports it. */
function decidedCopy({ target, method, release: r, items, fallbacks }: EnqueueRequest): DecidedCopy {
  const torrent = r.source === 'torrent'
  return {
    target,
    method,
    name: torrent ? r.rawName : r.title,
    site: torrent ? r.site : r.source === 'zlibrary' ? 'Z-Library' : null,
    sizeBytes: r.source === 'youtubeMusic' ? null : r.sizeBytes,
    items: items.map((i) => ({ title: i.volume === undefined ? i.title : `${i.series} — Vol. ${i.volume}`, season: i.season ?? null, episode: i.episode ?? null })),
    fallbacks: (fallbacks ?? []).map((f) => (f.source === 'torrent' ? f.rawName : f.title))
  }
}

/** The copies Auto queued, for the log: the first few by name and site, with how many next copies each carries. */
function describePicks(requests: EnqueueRequest[]): string {
  const one = ({ release: r, fallbacks }: EnqueueRequest): string =>
    (r.source === 'torrent' ? `"${r.rawName}" from ${r.site} (${gb(r.sizeBytes)})` : `"${r.title}" (${r.source === 'zlibrary' ? 'Z-Library' : 'YouTube Music'})`) +
    (fallbacks?.length ? `, ${fallbacks.length} next ${fallbacks.length === 1 ? 'copy' : 'copies'}` : '')
  const shown = requests.slice(0, 3).map(one).join('; ')
  return requests.length > 3 ? `${shown}; and ${requests.length - 3} more` : shown
}

/** One line per Auto (SPEC: Log file): what it found, what it did, how long it took, which sites were still waiting for a check. */
function logAuto(title: string, ms: number, gather: Gather, what: string): void {
  const waiting = gather.waiting.size > 0 ? `; left out waiting for a check: ${[...gather.waiting].join(', ')}` : ''
  console.info(`[grab] Auto "${title}": ${gather.pool.length + zlibraryCopies(gather).length} copies found in ${(ms / 1000).toFixed(1)} s; ${what}${waiting}`)
}

function promptFor(plan: Plan): GrabPrompt | null {
  if (plan.have === 0) return null
  if (plan.unit === null || plan.have >= plan.total) return { kind: 'again' }
  return { kind: 'partly', have: plan.have, total: plan.total, unit: plan.unit }
}

export function createGrabService(deps: ServiceDeps, services: GrabDeps, options: GrabOptions = {}): GrabService {
  const kit: Kit = {
    services,
    settings: () => deps.settings.get(),
    now: options.now ?? Date.now,
    newId: options.newId ?? randomUUID,
    rank: options.rank ?? rank,
    parseTitle: options.parseTitle ?? parseTitle
  }
  const history = createHistory(deps.db)
  const cache = createListCache(kit.now)

  // What Auto gathered when it stopped to ask a person (the format window, the VPN warning, a copy it offers), by
  // target: the answer is ranked from the same copies, with no second search and no second wait for a site's check.
  // `offers`: the copies put to the person, by the id the answer names (`take`), queued as is on their yes.
  const asked = new Map<string, { gather: Gather; mode: 'all' | 'missing'; at: number; offers: Map<string, EnqueueRequest[]> }>()
  const keepAsked = (target: GrabTarget, mode: 'all' | 'missing', gather: Gather, offers: Map<string, EnqueueRequest[]> = new Map()): void => {
    asked.set(targetKey(target), { gather, mode, at: kit.now(), offers })
  }
  const takeAsked = (target: GrabTarget, mode: 'all' | 'missing'): { gather: Gather; offers: Map<string, EnqueueRequest[]> } | null => {
    const key = targetKey(target)
    const kept = asked.get(key)
    asked.delete(key)
    for (const [k, e] of asked) if (kit.now() - e.at > ASKED_TTL_MS) asked.delete(k)
    if (!kept || kept.mode !== mode || kit.now() - kept.at > ASKED_TTL_MS) return null
    return { gather: { ...kept.gather, settled: true }, offers: kept.offers }
  }

  // What the sites answered while the person chose a book's edition, by target: the Auto that follows asks nothing twice.
  const looks = new Map<string, { at: number; look: Promise<EditionsLook> }>()
  const freshLook = (target: GrabTarget): Promise<EditionsLook> | undefined => {
    for (const [key, { at }] of looks) if (kit.now() - at > ASKED_TTL_MS) looks.delete(key)
    return looks.get(targetKey(target))?.look
  }
  /** Without them an edition's PDF and EPUB may stand apart: not worth a long wait. */
  const printingsInTime = (bookId: string): Promise<string[][]> => {
    const late = Promise.withResolvers<string[][]>()
    const timer = setTimeout(() => late.resolve([]), PRINTINGS_PATIENCE_MS)
    return Promise.race([services.books.printings(bookId).catch(() => []), late.promise]).finally(() => clearTimeout(timer))
  }
  const editions = async (target: GrabTarget): Promise<FoundEdition[]> => {
    if (target.kind !== 'book' && target.kind !== 'bookVolume') return []
    let look = freshLook(target)
    if (!look) {
      const key = targetKey(target)
      const printings = target.kind === 'book' && !target.audio ? printingsInTime(target.bookId) : Promise.resolve([])
      look = services.books.details(target.bookId).then((book) => lookForEditions(kit, bookCtx(kit, target, book), printings))
      looks.set(key, { at: kit.now(), look })
      // A look that brought nothing (the site did not answer) is made again next time.
      const forget = (): void => {
        if (looks.get(key)?.look === look) looks.delete(key)
      }
      look.then((found) => found.editions.length === 0 && forget(), forget)
    }
    return (await look).editions.map(({ copies: _copies, ...edition }) => edition)
  }

  // Video copies say which version they are (music rows none): the versions found ride along for Auto to ask about.
  const single = (ranking: Promise<Ranking>, format: GrabFormat | undefined, subtitles: readonly AudioLanguage[] = []): Promise<AutoResult> =>
    ranking.then((r) => ({ ...singleResult(r, format, true, subtitles), versions: versionsOf(r.candidates, format) }))

  async function plan(target: GrabTarget): Promise<Plan> {
    switch (target.kind) {
      case 'movie':
        return moviePlan(target.tmdbId)
      case 'episode':
        return episodePlan(target.tmdbId, target.season, target.episode)
      case 'season':
        return seasonPlan(target.tmdbId, target.season)
      case 'show':
        return showPlan(target.tmdbId)
      case 'song':
        return songPlan(target)
      case 'album':
        return albumPlan(target)
      case 'ytmSong':
        return ytmSongPlan(target)
      case 'book':
      case 'bookVolume':
        return bookPlan(target)
      case 'bookSeries':
        return seriesPlan(target)
    }
  }

  async function moviePlan(tmdbId: number): Promise<Plan> {
    const m = await loadMovie(kit, tmdbId)
    return {
      title: m.title,
      artwork: m.posterUrl,
      originalLanguage: m.originalLanguage,
      notOut: m.notOut ? (m.releaseDate ?? '') : null,
      have: history.movieDownloaded(tmdbId) ? 1 : 0,
      total: 1,
      unit: null,
      list: (gather, only) => movieRanking(kit, m, false, gather, only),
      auto: (_mode, gather, format, only) => single(movieRanking(kit, m, true, gather, only), format, askedLanguages(kit, gather).subtitles)
    }
  }

  async function episodePlan(tmdbId: number, season: number, episode: number): Promise<Plan> {
    const show = await loadShow(kit, tmdbId)
    const ep = findEpisode(show, season, episode)
    return {
      title: episodeTitle(show, season, episode),
      artwork: show.posterUrl,
      originalLanguage: show.originalLanguage,
      notOut: ep.aired ? null : (ep.airDate ?? ''),
      have: history.episodes(tmdbId).has(episodeKey(season, episode)) ? 1 : 0,
      total: 1,
      unit: null,
      list: (gather, only) => episodeRanking(kit, show, ep, gather, only),
      auto: (_mode, gather, format, only) => single(episodeRanking(kit, show, ep, gather, only), format, askedLanguages(kit, gather).subtitles)
    }
  }

  async function seasonPlan(tmdbId: number, seasonNumber: number): Promise<Plan> {
    const show = await loadShow(kit, tmdbId)
    const season = findSeason(show, seasonNumber)
    const aired = airedEpisodes(season)
    const done = history.episodes(tmdbId)
    const isDone = (e: { season: number; number: number }): boolean => done.has(episodeKey(e.season, e.number))
    return {
      title: seasonTitle(show, seasonNumber),
      artwork: show.posterUrl,
      originalLanguage: show.originalLanguage,
      notOut: aired.length === 0 ? firstAirDate(season.episodes) : null,
      have: aired.filter(isDone).length,
      total: aired.length,
      unit: 'episodes',
      list: (gather, only) => seasonRanking(kit, show, seasonNumber, aired, gather, only),
      auto: (mode, gather, format, only) => autoSeason(kit, show, season, wantedFor(aired, isDone, mode), gather, format, only)
    }
  }

  async function showPlan(tmdbId: number): Promise<Plan> {
    const show = await loadShow(kit, tmdbId)
    const aired = show.seasons.flatMap(airedEpisodes)
    const done = history.episodes(tmdbId)
    const isDone = (e: { season: number; number: number }): boolean => done.has(episodeKey(e.season, e.number))
    return {
      title: show.title,
      artwork: show.posterUrl,
      originalLanguage: show.originalLanguage,
      notOut: aired.length === 0 ? firstAirDate(show.seasons.flatMap((s) => s.episodes)) : null,
      have: aired.filter(isDone).length,
      total: aired.length,
      unit: 'episodes',
      list: (gather, only) => showRanking(kit, show, aired, gather, only),
      auto(mode, gather, format, only) {
        const missingAnywhere = aired.some((e) => !isDone(e))
        return autoShow(kit, show, (season) => (mode === 'missing' && missingAnywhere ? airedEpisodes(season).filter((e) => !isDone(e)) : airedEpisodes(season)), gather, format, only)
      }
    }
  }

  async function songPlan(target: Extract<GrabTarget, { kind: 'song' }>): Promise<Plan> {
    const info = await loadSong(kit, target.recordingId, target.albumId)
    const downloaded = history.songDownloaded(target.recordingId, target.albumId)
    const ctx = songCtx(target, info, downloaded)
    return {
      title: ctx.title,
      artwork: info.album.coverUrl,
      notOut: null,
      have: downloaded ? 1 : 0,
      total: 1,
      unit: null,
      list: (gather, only) => musicRanking(kit, ctx, false, gather, only),
      auto: (_mode, gather, format, only) => single(musicRanking(kit, ctx, true, gather, only), format)
    }
  }

  /** A song the catalog does not list: its YouTube Music video is the one copy there is. */
  async function ytmSongPlan(target: Extract<GrabTarget, { kind: 'ytmSong' }>): Promise<Plan> {
    const downloaded = history.songDownloaded(target.videoId, ytmAlbumId(target.videoId))
    const ctx = ytmSongCtx(target, downloaded)
    const ranking = async (): Promise<Ranking> => {
      const c = await youtubeCandidate(kit, ctx)
      return { candidates: c ? [c] : [], bestId: c?.row.id ?? null, safeId: c?.row.id ?? null, nearMiss: null }
    }
    return {
      title: target.title,
      artwork: null,
      notOut: null,
      have: downloaded ? 1 : 0,
      total: 1,
      unit: null,
      list: () => ranking(),
      auto: (_mode, _gather, format) => single(ranking(), format)
    }
  }

  async function albumPlan(target: Extract<GrabTarget, { kind: 'album' }>): Promise<Plan> {
    const album = await services.music.album(target.albumId)
    if (album.tracks.length === 0) throw new AppError('NOT_FOUND', `${album.title} has no songs listed`)
    const done = history.albumSongs(target.albumId)
    const isDone = (t: { recordingId: string }): boolean => done.has(t.recordingId)
    const have = album.tracks.filter(isDone).length
    const everything = have === album.tracks.length
    return {
      title: album.title,
      artwork: album.coverUrl,
      notOut: null,
      have,
      total: album.tracks.length,
      unit: 'songs',
      list: (gather, only) => musicRanking(kit, albumCtx(target, album, album.tracks, everything), false, gather, only),
      auto: (mode, gather, format, only) => autoAlbum(kit, albumCtx(target, album, wantedFor(album.tracks, isDone, mode), everything), gather, format, only)
    }
  }

  /** A book on its own, or one volume of a series. */
  async function bookPlan(target: Extract<GrabTarget, { kind: 'book' | 'bookVolume' }>): Promise<Plan> {
    const book = await services.books.details(target.bookId)
    const ctx = bookCtx(kit, target, book)
    const volume = target.kind === 'bookVolume' ? target.volume : null
    const downloaded = ctx.audio ? history.audiobookDownloaded(target.bookId) : history.bookVolumes(target.bookId).has(volume)
    return {
      title: ctx.title,
      artwork: book.volumes?.find((v) => v.number === volume)?.coverUrl ?? book.coverUrl,
      notOut: null,
      have: downloaded ? 1 : 0,
      total: 1,
      unit: null,
      list: (gather, only) => bookRanking(kit, ctx, gather, only),
      auto: (_mode, gather, format, only) => single(bookRanking(kit, ctx, gather, only), format)
    }
  }

  async function seriesPlan(target: Extract<GrabTarget, { kind: 'bookSeries' }>): Promise<Plan> {
    const book = await services.books.details(target.bookId)
    const volumes = (book.volumes ?? []).map((v) => v.number)
    if (volumes.length === 0) throw new AppError('NOT_FOUND', `${book.title} has no volumes listed`)
    const done = history.bookVolumes(target.bookId)
    const isDone = (n: number): boolean => done.has(n)
    return {
      title: book.title,
      artwork: book.coverUrl,
      notOut: null,
      have: volumes.filter(isDone).length,
      total: volumes.length,
      unit: 'volumes',
      list: (gather, only) => seriesRanking(kit, bookCtx(kit, target, book, volumes), gather, only),
      auto: (mode, gather, _format, only) => autoSeries(kit, bookCtx(kit, target, book, wantedFor(volumes, isDone, mode)), gather, only)
    }
  }

  /** Direct torrents only (never debrid, YouTube Music or Z-Library, whose torrent fallbacks the queue checks itself): true when the person must be warned first. */
  async function needsVpnConfirm(requests: EnqueueRequest[], accepted: boolean | undefined): Promise<boolean> {
    if (accepted || !requests.some((r) => r.method === 'torrent')) return false
    return services.vpn.shouldWarn()
  }

  async function musicFallback({ title, target, recordingIds }: MusicFallbackRequest): Promise<MusicFallbackAnswer> {
    const started = kit.now()
    let ctx: MusicCtx
    if (target.kind === 'song') ctx = songCtx(target, await loadSong(kit, target.recordingId, target.albumId), false)
    else if (target.kind === 'album') {
      const album = await services.music.album(target.albumId)
      const wanted = new Set(recordingIds)
      ctx = albumCtx(target, album, album.tracks.filter((t) => wanted.has(t.recordingId)), false)
    } else return { found: false, reason: 'noCopy' }
    if (ctx.tracks.length === 0) return { found: false, reason: 'noCopy' }
    const gather = newGather()
    const ranking = await torrentRanking(kit, ctx, true, gather)
    // Nobody is there to ask: only a copy that states its format.
    const [request] = singleResult(ranking, undefined, false).requests
    const what = `YouTube Music fallback, ${ctx.tracks.length} ${ctx.tracks.length === 1 ? 'song' : 'songs'} of ${title}`
    if (!request) {
      logAuto(what, kit.now() - started, gather, 'no good match')
      return { found: false, reason: 'noCopy' }
    }
    if (await needsVpnConfirm([request], undefined)) {
      logAuto(what, kit.now() - started, gather, `found ${describePicks([request])}, not started: a direct torrent with no VPN on`)
      return { found: false, reason: 'needsVpn' }
    }
    logAuto(what, kit.now() - started, gather, `picked ${describePicks([request])}`)
    return { found: true, method: request.method, release: request.release, fallbacks: request.fallbacks ?? [] }
  }

  /** `asked` is what the user pressed Download on: every screen finds its status through it, whatever finer rows the queue got. */
  function enqueueAll(requests: EnqueueRequest[], asked: GrabTarget): number[] {
    return requests.map((r) => services.downloads.enqueue({ ...r, asked }))
  }

  // Targets with a request still being worked out (searching the sites): a second click on the same
  // button must not start a second search that would queue the same thing twice.
  const inFlight = new Set<string>()
  async function once<T>(target: GrabTarget, title: () => string | Promise<string>, work: () => Promise<T>): Promise<T | { status: 'alreadyQueued'; title: string }> {
    const key = targetKey(target)
    if (inFlight.has(key)) return { status: 'alreadyQueued', title: await title() }
    inFlight.add(key)
    try {
      return await work()
    } finally {
      inFlight.delete(key)
    }
  }

  /** The saved quality and the languages asked a film's or show's list starts from (SPEC › Interactive list — filters). */
  const defaultWants = (target: GrabTarget, gather: Gather): ListWants => {
    const { quality } = kit.settings()
    return { resolution: target.kind === 'movie' ? quality.video.resolution.movies : quality.video.resolution.tv, spoken: askedLanguages(kit, gather).audio }
  }

  const listOf = (target: GrabTarget, p: Plan, ranking: Ranking, gather: Gather): ReleaseList => {
    const defaults = p.originalLanguage === undefined ? null : defaultWants(target, gather)
    return {
      target,
      title: p.title,
      ...listRows(kit, target, ranking),
      waiting: [...gather.waiting],
      sites: [...gather.sites.keys()],
      filters: defaults && { defaults, wants: gather.wants ?? defaults, originalLanguage: p.originalLanguage ?? null }
    }
  }

  /** Tells the windows where a request stands: the sites asked, how many are over, who is still out. */
  const announce = (target: GrabTarget, gather: Gather, phase: 'searching' | 'waiting' | 'over', pickAt: number | null = null): void =>
    deps.events.emit('grab.progress', { target, phase, ...countSites(gather.sites), pickAt })

  /** Every answer of an Auto run but what becomes of the copies it picks. */
  type AutoAnswer = Exclude<GrabDecision, { status: 'picked' }>

  /** The copies one Auto run settled on, for its end to queue or report. `offers`: what was put to the person, when these are one of them. */
  interface Picked {
    p: Plan
    mode: Mode
    requests: EnqueueRequest[]
    gather: Gather
    started: number
    offers?: Map<string, EnqueueRequest[]>
  }

  /** How an Auto run ends: grab.auto queues and keeps its copies for the person's answers; grab.decide does neither. */
  interface AutoEnd<R> {
    keeps: boolean
    picked(picked: Picked): Promise<R>
  }

  /**
   * Auto asks every site; those left out because their check waits for a person get AUTO_WAIT_MS (counted
   * from the moment the others have answered) to pass it. Each check that passes in time is searched
   * and its copies join the pick; after the cap Auto picks among what arrived (a site still waiting is
   * left out of this pick, and `noMatch` names it so the screen can offer to carry on when it passes).
   */
  async function autoOnce<R>(
    target: GrabTarget,
    choice: GrabChoice | undefined,
    given: GrabFormat | undefined,
    take: string | undefined,
    languages: LanguageRequest | undefined,
    anyway: boolean,
    version: FilmVersion | undefined,
    edition: string | undefined,
    end: AutoEnd<R>
  ): Promise<R | AutoAnswer> {
    const keep = end.keeps ? keepAsked : (): void => {}
    const p = await plan(target)
    // What to do with a best copy whose format is unsure: the answer just given, else the one the person asked us to remember. That one is about video: music asks every time.
    const format = target.kind === 'song' || target.kind === 'album' ? given : answerFor(deps.settings.get().quality.unsure, given)
    if (p.notOut !== null) return { status: 'notOut', title: p.title, releaseDate: p.notOut }
    if (services.downloads.isQueued(target)) return { status: 'alreadyQueued', title: p.title }
    if (choice === undefined) {
      const prompt = promptFor(p)
      if (prompt) return { status: 'needsChoice', title: p.title, prompt }
    }
    const mode = choice === 'missing' ? 'missing' : 'all'
    const started = kit.now()
    // Answering Auto's own question: the copies it found then, not a new search.
    const kept = end.keeps ? takeAsked(target, mode) : null
    // The person took a copy Auto offered (a near miss, a closest copy, one without the subtitles): queued as is, nothing is searched again.
    const taken = take === undefined ? undefined : kept?.offers.get(take)
    if (kept && taken) return end.picked({ p, mode, requests: taken, gather: kept.gather, started, offers: kept.offers })
    const gather = kept?.gather ?? newGather()
    if (languages) gather.languages = languages
    // Every answer to a later question carries the version on; a call without one is a fresh press, asked again.
    gather.version = version
    gather.edition = edition
    gather.looked = freshLook(target)?.then(
      ({ answers, pool, printings }) => ({ answers, pool, printings }),
      () => ({ answers: new Map(), pool: [], printings: [] })
    )
    // Before searching (video): must-have spoken languages that will probably find nothing are said first.
    if (p.originalLanguage !== undefined && !kept && !anyway) {
      const warning = unlikelyLanguages(askedLanguages(kit, gather), p.originalLanguage, await siteLanguages())
      if (warning) return { status: 'unlikelyLanguages', title: p.title, warning }
    }
    let phase: 'searching' | 'waiting' = 'searching'
    let pickAt: number | null = null
    gather.onChange = () => announce(target, gather, phase, phase === 'waiting' ? pickAt : null)

    // What became of each waiting site's check, from before the wait starts: a person may pass one while the other sites are still answering.
    const checks = new Map<string, 'passed' | 'failed'>()
    let wake: (() => void) | null = null
    const unsubscribe = deps.events.subscribe((event, payload) => {
      if (event !== 'cloudflare.check') return
      const { site, state } = payload as EventMap['cloudflare.check']
      if (state === 'shown') checks.delete(site)
      else checks.set(site, state)
      wake?.()
    })
    let capTimer: NodeJS.Timeout | undefined
    try {
      announce(target, gather, 'searching')
      let result = await p.auto(mode, gather, format)
      if (!kept && gather.waiting.size > 0) {
        let capped = false
        pickAt = kit.now() + AUTO_WAIT_MS
        capTimer = setTimeout(() => {
          capped = true
          wake?.()
        }, AUTO_WAIT_MS)
        for (;;) {
          // A check that was not passed is given up on: that site is over, and nothing more is coming from it.
          for (const site of gather.waiting) if (checks.get(site) === 'failed') gather.sites.set(site, 'done')
          const open = [...gather.waiting].filter((site) => checks.get(site) !== 'failed')
          const passed = open.find((site) => checks.get(site) === 'passed')
          if (passed !== undefined) {
            checks.delete(passed)
            gather.waiting.delete(passed)
            phase = 'searching'
            result = await p.auto(mode, gather, format, passed)
            continue
          }
          if (open.length === 0 || capped) break
          phase = 'waiting'
          announce(target, gather, 'waiting', pickAt)
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = null
        }
      }
      const { requests, ask, offer, closest, outside, lacking, versions } = result
      // The copies Auto may take come in several versions (Extended, Director's Cut, …) and none was chosen: ask which one first.
      if (gather.version === undefined && versions && versions.length > 1) {
        logAuto(p.title, kit.now() - started, gather, `asks which version: ${versions.map((v) => `${v.version} (${v.copies})`).join(', ')}`)
        keep(target, mode, gather)
        return { status: 'needsVersion', title: p.title, versions }
      }
      // The best copy's format is unsure and nobody has said what to do: nothing is queued until the person answers.
      if (ask) {
        logAuto(p.title, kit.now() - started, gather, `asks about a copy from ${ask.unsure.site} that does not state its format`)
        keep(target, mode, gather)
        return { status: 'needsConfirm', title: p.title, unsure: ask.unsure, confirmed: ask.confirmed, more: ask.more }
      }
      // The copy Auto would take says it has other subtitles, and no comparable copy has the wanted ones: ask first.
      if (lacking) {
        const id = kit.newId()
        logAuto(p.title, kit.now() - started, gather, `asks about ${describePicks([lacking.request])}, which has no ${lacking.missing.join(', ')} subtitles`)
        keep(target, mode, gather, new Map([[id, [lacking.request]]]))
        return { status: 'needsSubtitles', title: p.title, id, copy: lacking.copy, missing: lacking.missing }
      }
      if (requests.length === 0 && gather.waiting.size === 0) {
        // Nothing fits every setting, but one copy with the wanted sound comes close: offer it, queue nothing yet.
        if (offer) {
          const id = kit.newId()
          logAuto(p.title, kit.now() - started, gather, `offers a near miss from ${offer.copy.site} (${describeNearMiss(offer.nearMiss)})`)
          keep(target, mode, gather, new Map([[id, [offer.request]]]))
          return { status: 'needsNearMiss', title: p.title, id, copy: offer.copy, nearMiss: offer.nearMiss }
        }
        // Copies were found that would do but lack a must-have spoken language: the closest ones, to take or not.
        if (closest && closest.length > 0) {
          const ids = closest.map(() => kit.newId())
          // 'original' named as the title's own language when TMDB says it, even one the settings cannot list (Japanese).
          const original = normalLanguage(p.originalLanguage) ?? 'original'
          const musts = [...new Set(askedLanguages(kit, gather).audio.filter((a) => a.need === 'must').map((a) => (a.lang === 'original' ? original : a.lang)))]
          logAuto(p.title, kit.now() - started, gather, `no copy with every must-have language; offers ${closest.map((c) => ('plan' in c ? [...describeCopies(c.plan), ...c.plan.missing.map((m) => `${m.copies} without ${m.language}`)] : [`1 copy without ${c.missing.join(' and ')}`, ...describeLeft(c.left)]).join(', ')).join('; ')}`)
          keep(target, mode, gather, new Map(closest.map((c, i) => [ids[i]!, c.requests])))
          return {
            status: 'needsClosest',
            title: p.title,
            musts,
            copies: closest.map(({ requests: _, ...told }, i) => ({ id: ids[i]!, ...told }))
          }
        }
      }
      // Every copy found misses the resolution or size limits: the best of them, asked once for the whole request. Not
      // held back by a site still waiting for its check: the person is told a better copy may be there.
      if (requests.length === 0 && outside && !offer && !closest) {
        const id = kit.newId()
        logAuto(p.title, kit.now() - started, gather, `offers ${describePicks(outside.requests)}, outside the limits (${'plan' in outside ? describePlan(outside.plan) : [describeOutside(outside.limits), ...describeLeft(outside.left)].join(', ')})`)
        keep(target, mode, gather, new Map([[id, outside.requests]]))
        const told = 'plan' in outside ? { plan: outside.plan } : { copy: outside.copy, outside: outside.limits, left: outside.left }
        return { status: 'needsNearMiss', title: p.title, id, ...told, waiting: [...gather.waiting] }
      }
      if (requests.length === 0) {
        logAuto(p.title, kit.now() - started, gather, 'no good match')
        return { status: 'noMatch', title: p.title, waiting: [...gather.waiting] }
      }
      return await end.picked({ p, mode, requests, gather, started })
    } finally {
      clearTimeout(capTimer)
      unsubscribe()
      gather.onChange = undefined
      announce(target, gather, 'over')
    }
  }

  /** The languages of the sites a search asks (the recommended set when on, and the enabled accounts), ISO 639-1. */
  async function siteLanguages(): Promise<Set<string>> {
    const ids = new Set(services.indexers.accounts().filter((a) => a.enabled).map((a) => a.definitionId))
    if (deps.settings.get().sites.useRecommended) for (const s of (await services.indexers.recommended()).sites) ids.add(s.id)
    const found = new Set<string>()
    for (const entry of await services.indexers.catalog()) {
      const lang = ids.has(entry.id) ? normalLanguage(entry.language) : null
      if (lang) found.add(lang)
    }
    return found
  }

  /**
   * What the languages window before Auto starts from: the saved languages, and those of the show's latest download
   * when they differ (asked for one season or episode, they likely suit the next one too).
   */
  async function autoLanguages(target: GrabTarget): Promise<AutoLanguages> {
    const p = await plan(target)
    const originalLanguage = p.originalLanguage ?? null
    const { audio, playsFirst, subtitles, askBeforeAuto: ask } = kit.settings().languages
    const mine: LanguageRequest = { audio, playsFirst, subtitles }
    const base = { ask, title: p.title, originalLanguage, mine, previous: null }
    if (target.kind !== 'episode' && target.kind !== 'season' && target.kind !== 'show') return base
    const last = deps.db
      .prepare(`SELECT languages, target FROM downloads WHERE media = 'tv' AND languages IS NOT NULL AND json_extract(target, '$.tmdbId') = ? ORDER BY id DESC LIMIT 1`)
      .get(target.tmdbId) as { languages: string; target: string } | undefined
    if (!last) return base
    const stored = JSON.parse(last.languages) as LanguageRequest
    if (sameRequest(stored, resolveLanguageRequest(mine, originalLanguage))) return base
    const from = JSON.parse(last.target) as GrabTarget
    return { ...base, previous: { languages: stored, season: from.kind === 'season' || from.kind === 'episode' ? from.season : null } }
  }

  // Joins run one after the other: each one adds to what the last one gathered.
  let joining: Promise<unknown> = Promise.resolve()

  // One walk per album at a time: the album page and the Interactive list may both ask.
  const alternatives = new Map<string, Promise<AlbumAlternatives>>()

  async function findAlternatives(albumId: string): Promise<AlbumAlternatives> {
    const answer = (albums: AlbumAlternatives['albums'], complete: boolean, reason: AlbumAlternatives['reason'] = null): AlbumAlternatives => ({ albumId, albums, complete, reason })
    let candidates
    try {
      const wanted = await services.music.album(albumId)
      candidates = scoreAlternatives(wanted, await services.music.tracklists(wanted.artistId))
      console.info(`[grab] album alternatives for "${wanted.title}": ${candidates.length} albums hold at least half its songs`)
    } catch (error) {
      console.info(`[grab] album alternatives for ${albumId}: MusicBrainz out of reach (${String(error)})`)
      return answer([], true, 'unreachable')
    }
    const ctxOf = (view: AlbumView): MusicCtx => albumCtx({ kind: 'album', albumId: view.id }, view, view.tracks, false)
    const found = await findAvailable(
      candidates,
      {
        open: (candidate) => services.music.album(candidate.albumId),
        torrent: async (view) => (await torrentRanking(kit, ctxOf(view), true)).safeId !== null,
        youtube: async (view) => (await youtubeCandidate(kit, ctxOf(view))) !== null,
        show: (candidate, view, source) => ({
          albumId: view.id,
          title: view.title,
          artist: view.artist,
          year: view.year,
          kind: view.kind,
          coverUrl: view.coverUrl,
          source,
          shared: candidate.shared,
          sharedCount: candidate.shared.length,
          wantedCount: candidate.wantedCount,
          extraCount: candidate.extraCount
        })
      },
      (albums) => deps.events.emit('grab.albumAlternativesProgress', answer(albums, false))
    )
    return answer(found.albums, true, found.failed && found.albums.length === 0 ? 'unreachable' : null)
  }

  return {
    musicFallback,
    async list(target, languages) {
      const p = await plan(target)
      const gather = newGather()
      if (languages) gather.languages = languages
      gather.onChange = () => announce(target, gather, 'searching')
      let ranking: Ranking
      try {
        ranking = await p.list(gather)
      } finally {
        // Later joins change the list on screen, not this loading; they stay silent.
        gather.onChange = undefined
        announce(target, gather, 'over')
      }
      const list = listOf(target, p, ranking, gather)
      // The picture rides on each request, so the copy picked later is queued with it. The copies Auto would take
      // next ride too: the queue offers them only when the person says to use another copy (SPEC › broken timestamps).
      const requestsOf = (r: Ranking): Map<string, EnqueueRequest> =>
        new Map(r.candidates.map((c) => [c.row.id, { ...withFallbacks(r, c), artwork: p.artwork, handPicked: true }]))
      cache.put(target, {
        list,
        requests: requestsOf(ranking),
        rejoin: async (site) => {
          gather.waiting.delete(site)
          const joined = await p.list(gather, site)
          return { list: listOf(target, p, joined, gather), requests: requestsOf(joined) }
        },
        rerank: async (wants) => {
          gather.wants = wants
          // Settled: nothing is asked again, the copies already found are ranked for the new wants.
          const ranked = await p.list({ ...gather, settled: true })
          return { list: listOf(target, p, ranked, gather), requests: requestsOf(ranked) }
        }
      })
      return list
    },

    join(target, site) {
      const run = async (): Promise<ReleaseJoin> => {
        const cached = cache.get(target)
        if (!cached) throw new AppError('NOT_FOUND', 'That list is no longer available. Open the list again.')
        const before = new Set(cached.list.rows.map((r) => r.id))
        const { list, requests } = await cached.rejoin(site)
        // The user may have opened a newer list for this target meanwhile; that one stays.
        if (cache.get(target) === cached) cache.put(target, { ...cached, list, requests })
        return { list, added: list.rows.filter((r) => !before.has(r.id)).length }
      }
      const result = joining.then(run, run)
      joining = result.catch(() => undefined)
      return result
    },

    rerank(target, wants) {
      // In line with the joins: a join that lands meanwhile ranks for the new wants, and neither overwrites the other.
      const run = async (): Promise<ReleaseList> => {
        const cached = cache.get(target)
        if (!cached) throw new AppError('NOT_FOUND', 'That list is no longer available. Open the list again.')
        const { list, requests } = await cached.rerank(wants)
        if (cache.get(target) === cached) cache.put(target, { ...cached, list, requests })
        return list
      }
      const result = joining.then(run, run)
      joining = result.catch(() => undefined)
      return result
    },

    async auto(target, choice, vpnAccepted, format, take, languages, anyway, version, edition) {
      const queue = async ({ p, mode, requests, gather, started, offers }: Picked): Promise<GrabOutcome> => {
        if (await needsVpnConfirm(requests, vpnAccepted)) {
          keepAsked(target, mode, gather, offers)
          return { status: 'needsVpnConfirm', title: p.title }
        }
        logAuto(p.title, kit.now() - started, gather, `${offers ? 'took the offered' : 'picked'} ${describePicks(requests)}`)
        return { status: 'queued', title: p.title, downloadIds: enqueueAll(requests.map((r) => ({ ...r, artwork: p.artwork })), target) }
      }
      return once(target, async () => (await plan(target)).title, () => autoOnce(target, choice, format, take, languages, anyway === true, version, edition, { keeps: true, picked: queue }))
    },

    editions,

    decide(target, choice, format, languages, anyway, version, edition) {
      const report = async ({ p, requests, gather, started }: Picked): Promise<GrabDecision> => {
        logAuto(p.title, kit.now() - started, gather, `would pick ${describePicks(requests)} (decision only, nothing queued)`)
        return { status: 'picked', title: p.title, copies: requests.map(decidedCopy) }
      }
      return autoOnce(target, choice, format, undefined, languages, anyway === true, version, edition, { keeps: false, picked: report })
    },

    languages: autoLanguages,

    async pick(target, releaseId, vpnAccepted) {
      const cached = cache.get(target)
      const request = cached?.requests.get(releaseId)
      if (!cached || !request) {
        throw new AppError('NOT_FOUND', 'That list is no longer available. Open the list again and pick a copy.')
      }
      return once(target, () => cached.list.title, async () => {
        if (services.downloads.isQueued(target)) return { status: 'alreadyQueued', title: cached.list.title } as const
        if (await needsVpnConfirm([request], vpnAccepted)) return { status: 'needsVpnConfirm', title: cached.list.title } as const
        return { status: 'queued', title: cached.list.title, downloadIds: enqueueAll([request], target) } as const
      })
    },

    albumAlternatives(albumId) {
      const running = alternatives.get(albumId)
      if (running) return running
      const walk = findAlternatives(albumId).finally(() => alternatives.delete(albumId))
      alternatives.set(albumId, walk)
      return walk
    }
  }
}
