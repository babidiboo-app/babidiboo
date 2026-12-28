// Searching the indexers and ranking what came back, shared by every kind of target.
import type { FilmVersion, GrabTarget, LanguageRequest, ListWants, ReleaseRow } from '@shared/types'
import type { ChosenRelease, EnqueueRequest } from '../downloads/types'
import type { IndexerQuery, RawRelease } from '../indexers'
import type { FilmYears } from '../releases'
import type { ZlibraryCopy } from '../zlibrary/types'
import { dropFakeBatches } from './fakes'
import type { Candidate, Kit, Ranking } from './types'

/** What was found while a person chose a book's edition. */
export interface Looked {
  /** Z-Library's answers, by the text it was asked. */
  answers: ReadonlyMap<string, ZlibraryCopy[]>
  /** The torrents of an audiobook, a comic or a manga. */
  pool: readonly RawRelease[]
  /** The book numbers of each printing the catalog knows. */
  printings: readonly (readonly string[])[]
}

/**
 * What one list's searches have gathered, kept so a site that waited on its "I am human" check
 * can join later: every copy found so far, the sites left out waiting, and the id of each row so
 * a re-ranked list keeps its rows' ids (the screen keeps its open details and "downloaded" marks).
 */
export interface Gather {
  pool: RawRelease[]
  /** Names of sites left out because their check window was on screen. */
  waiting: Set<string>
  ids: Map<string, string>
  /** Where each asked site stands in its latest round (cumulative across rounds, in the order first asked). */
  sites: Map<string, SiteState>
  /** Called whenever a site's state changes: the list or Auto in progress tells the windows. */
  onChange?: () => void
  /** Books: what Z-Library answered, by the text it was asked. */
  zlibrary: Map<string, ZlibraryCopy[]>
  /** Books: see `Looked`; tells which copies are the same edition. */
  printings: Looked['printings']
  /** Books: what the sites answered (or are answering) while the person chose an edition, used before asking. Never rejects. */
  looked?: Promise<Looked>
  /** Music's YouTube row is looked up once per list: null = looked up, no match. */
  youtube?: Candidate | null
  /**
   * The sites were already asked this question (Auto kept its copies while a person answered its window):
   * nothing is asked again, the pool is ranked as it is.
   */
  settled?: boolean
  /** The Interactive filters the person set on this list: its pool is ranked for them (a later join too). Absent = the asked languages and saved quality. */
  wants?: ListWants
  /** The languages this search is for (Auto's question, or the Interactive list's request); absent = the saved ones. */
  languages?: LanguageRequest
  /** Auto: the version the person chose (needsVersion); every ranking of this pool keeps to it. Absent = every version. */
  version?: FilmVersion
  /** Auto on a book: the edition and format the person chose (a FoundFormat id); only its copies are taken. Absent = any edition. */
  edition?: string
}

/**
 * 'searching' = asked, no word yet; 'done' = nothing more is coming from it (copies, none, a failure
 * or no time left); 'check' = left out until a person passes its "I am human" check (not done).
 */
export type SiteState = 'searching' | 'done' | 'check'

export const newGather = (): Gather => ({ pool: [], waiting: new Set(), ids: new Map(), sites: new Map(), zlibrary: new Map(), printings: [] })

/** The languages a search ranks and queues for: the ones asked for it, else the saved ones. */
export const askedLanguages = (kit: Kit, gather: Gather | undefined): LanguageRequest => gather?.languages ?? kit.settings().languages

export interface SiteCount {
  total: number
  /** Sites that have answered, failed or been given up on. Never includes one that waits on a check. */
  done: number
  searching: string[]
  checks: string[]
}

/** What the windows show: "done of total sites answered", and who is still out. done === total only when truly settled. */
export function countSites(sites: ReadonlyMap<string, SiteState>): SiteCount {
  const count: SiteCount = { total: sites.size, done: 0, searching: [], checks: [] }
  for (const [name, state] of sites) {
    if (state === 'done') count.done++
    else if (state === 'check') count.checks.push(name)
    else count.searching.push(name)
  }
  return count
}

/** A copy as a result list shows it before its details page: a title and nothing else. */
const UNLINKED: RawRelease = { title: '', site: '', definitionId: '', private: false, sizeBytes: null, seeders: null, leechers: null, magnet: null, torrentUrl: null, infohash: null, publishedAt: null }

const EMPTY: Ranking = { candidates: [], bestId: null, safeId: null, nearMiss: null }

/** A copy the downloader can actually start: a magnet, a .torrent link, or at least an infohash. */
function usable(r: RawRelease): RawRelease | null {
  if (r.magnet || r.torrentUrl) return r
  if (r.infohash) return { ...r, magnet: `magnet:?xt=urn:btih:${r.infohash}` }
  return null
}

export const releaseKey = (r: RawRelease): string => r.infohash?.toLowerCase() ?? r.magnet ?? r.torrentUrl ?? `${r.site}|${r.title}`

/**
 * Merges results. The same copy listed by two sites (same infohash) is one row: the sighting with
 * more seeders speaks for it, and a size either site knew is kept. Copies that cannot be
 * downloaded are dropped.
 */
export function mergeReleases(into: RawRelease[], more: readonly RawRelease[]): RawRelease[] {
  const out = [...into]
  const at = new Map(out.map((r, i) => [releaseKey(r), i]))
  for (const r of more) {
    const ok = usable(r)
    if (!ok) continue
    const key = releaseKey(ok)
    const i = at.get(key)
    if (i === undefined) {
      at.set(key, out.length)
      out.push(ok)
      continue
    }
    const had = out[i]!
    const better = (ok.seeders ?? -1) > (had.seeders ?? -1) ? ok : had
    const other = better === ok ? had : ok
    // What a page said the copy speaks is kept whichever sighting speaks for it.
    const spoken = better.audioLanguages ?? other.audioLanguages
    out[i] = { ...better, sizeBytes: better.sizeBytes ?? other.sizeBytes, ...(spoken ? { audioLanguages: spoken } : {}) }
  }
  return out
}

/**
 * How long one search may take, in all its spellings and groups. When it is up the list is built
 * from the sites that answered; a site stuck on a Cloudflare check or just slow is left out
 * (SPEC: Cloudflare checks, Indexers) and takes part in the next search.
 */
export const SEARCH_BUDGET_MS = 25_000

/**
 * How long Auto gives the sites that wait for a person's "I am human" check, counted from the
 * moment the other sites have answered. A check passed within it joins the pick; after it Auto
 * picks among the copies that arrived and the late site is left out of that pick (SPEC: Cloudflare checks).
 */
export const AUTO_WAIT_MS = 30_000

/**
 * With fewer usable copies than this, the backup sites are asked too: a pick needs others behind it should it fail
 * (SPEC: Indexers › Which sites a search asks).
 */
const COPIES_ENOUGH = 3

/**
 * One group = the same question asked with different spellings; run one after the other (polite).
 * The sites are asked at the same time within each spelling, and all of it is due by `deadlineAt`.
 * With `bare` (a film asked as "title year"), a site that answered every spelling with nothing is asked
 * once more with `bare`, the title alone: old films' copies are often named after another year.
 * `audioFromPages`, `textSitesOnly` and `backups` go to the indexers as they are (see SearchOptions).
 * What comes back is free of fake batches, and inflated sharer counts carry the real number.
 */
export async function searchGroup(
  kit: Kit,
  queries: readonly IndexerQuery[],
  options: {
    deadlineAt?: number
    gather?: Gather
    only?: string
    accept?: (title: string) => boolean
    bare?: IndexerQuery
    audioFromPages?: 'opened' | 'all'
    textSitesOnly?: boolean
    backups?: boolean
  } = {}
): Promise<RawRelease[]> {
  const { deadlineAt = kit.now() + SEARCH_BUDGET_MS, gather, only, accept, bare, audioFromPages, textSitesOnly, backups } = options
  if (gather?.settled) return []
  kit.services.swarms?.warm()
  // Sites that answered with nothing so far; one that brought copies (or failed) once is out for good.
  const empty = new Set<string>()
  const brought = new Set<string>()
  const ask = (q: IndexerQuery, site: string | undefined): Promise<RawRelease[]> =>
    kit.services.indexers.search(q, {
      deadlineAt,
      ...(site === undefined ? {} : { site }),
      ...(accept ? { accept } : {}),
      ...(audioFromPages ? { audioFromPages } : {}),
      ...(textSitesOnly ? { textSitesOnly } : {}),
      ...(backups && site === undefined ? { backups } : {}),
      onSites: (names: string[]) => {
        if (!gather) return
        for (const name of names) gather.sites.set(name, 'searching')
        gather.onChange?.()
      },
      onSiteOver: (name: string, outcome: 'answered' | 'empty' | 'check') => {
        // A site that brought copies, failed or waits for its check once is not asked again.
        if (outcome === 'empty' && !brought.has(name)) empty.add(name)
        if (outcome !== 'empty') {
          brought.add(name)
          empty.delete(name)
        }
        if (!gather) return
        gather.sites.set(name, outcome === 'check' ? 'check' : 'done')
        gather.onChange?.()
      },
      ...(gather ? { onWaiting: (name: string) => gather.waiting.add(name) } : {})
    })
  let found: RawRelease[] = []
  for (const q of queries) found = mergeReleases(found, await ask(q, only))
  if (bare) {
    const again = await Promise.all([...empty].map((site) => ask(bare, site)))
    for (const more of again) found = mergeReleases(found, more)
  }
  found = dropFakeBatches(found)
  return kit.services.swarms ? kit.services.swarms.correct(found) : found
}

export function chosenTorrent(r: RawRelease): ChosenRelease {
  return {
    source: 'torrent',
    rawName: r.title,
    site: r.site,
    magnet: r.magnet,
    torrentUrl: r.torrentUrl,
    infohash: r.infohash,
    private: r.private,
    sizeBytes: r.sizeBytes,
    ...(r.audioLanguages ? { audioLanguages: r.audioLanguages } : {})
  }
}

/** Ranks the copies and wraps each ranked row with its request. Best row first, flagged. */
export function rankCandidates(
  kit: Kit,
  input: {
    target: GrabTarget
    releases: RawRelease[]
    runtimeMinutes: number | null
    musicSeconds?: (title: string) => number | null
    originalLanguage?: string | null
    seasonEpisodes?: Record<number, number>
    episodeMinutes?: Record<number, Record<number, number>>
    years?: FilmYears
    ids?: Map<string, string>
    wants?: ListWants
    /** The languages asked for; absent = the saved ones. */
    languages?: LanguageRequest
    /** Auto's chosen version; absent = every version. */
    version?: FilmVersion
  },
  toRequest: (raw: RawRelease) => EnqueueRequest
): Ranking {
  if (input.releases.length === 0) return EMPTY
  const result = kit.rank({
    target: input.target,
    releases: input.releases,
    settings: kit.settings(),
    runtimeMinutes: input.runtimeMinutes,
    originalLanguage: input.originalLanguage ?? null,
    downloadedNames: kit.services.downloads.downloadedNames(),
    ...(input.musicSeconds ? { musicSeconds: input.musicSeconds } : {}),
    ...(input.seasonEpisodes ? { seasonEpisodes: input.seasonEpisodes } : {}),
    ...(input.episodeMinutes ? { episodeMinutes: input.episodeMinutes } : {}),
    ...(input.years ? { years: input.years } : {}),
    ...(input.wants ? { wants: input.wants } : {}),
    ...(input.languages ? { languages: input.languages } : {}),
    ...(input.version ? { version: input.version } : {})
  })
  const best = result.best
  const make = (r: (typeof result.rows)[number]): Candidate => {
    const key = releaseKey(r.release)
    const id = input.ids?.get(key) ?? kit.newId()
    input.ids?.set(key, id)
    const row: ReleaseRow = { ...r.row, id, best: r === best }
    return { row, raw: r.release, request: toRequest(r.release), askFirst: r.askFirst, ok: r.ok, missing: r.missing, score: r.score, episodeBytes: r.episodeBytes, ...(r.outside ? { outside: r.outside } : {}) }
  }
  const all = result.rows.map(make)
  const bestCandidate = best ? all[result.rows.indexOf(best)] : undefined
  const candidates = bestCandidate ? [bestCandidate, ...all.filter((c) => c !== bestCandidate)] : all
  const safeRow = result.safe
  const safeCandidate = safeRow ? all[result.rows.indexOf(safeRow)] : undefined
  const close = result.nearMiss ? all[result.rows.indexOf(result.nearMiss.row)] : undefined
  return {
    candidates,
    bestId: bestCandidate?.row.id ?? null,
    safeId: safeCandidate?.row.id ?? null,
    nearMiss: close && result.nearMiss ? { id: close.row.id, nearMiss: result.nearMiss.nearMiss } : null,
    ...(input.seasonEpisodes ? { seasonEpisodes: input.seasonEpisodes } : {})
  }
}

/**
 * Asks the indexers group by group, ranking the relevant copies found so far after each. With
 * `lazy` it stops at the first group that yields a best match (Auto; for music one that states its format,
 * since one we only guess is the last resort); otherwise it asks every group so the list is complete (Interactive).
 * The `second` spellings (a film's other names) are asked of the sites that search by text once every group is
 * through: by Auto only when nothing would do, by the Interactive list always, so what the list holds never depends
 * on the settings (its filters work on everything found).
 * The backup sites come last, when all of that left too few usable copies.
 */
export async function searchAndRank(
  kit: Kit,
  input: {
    target: GrabTarget
    groups: readonly (readonly IndexerQuery[])[]
    keep: (raw: RawRelease) => boolean
    runtimeMinutes: number | null
    musicSeconds?: (title: string) => number | null
    originalLanguage?: string | null
    seasonEpisodes?: Record<number, number>
    episodeMinutes?: Record<number, Record<number, number>>
    /** A film's years, for the year part of the score. */
    years?: FilmYears
    /** A film's title alone, asked once more of each site that had nothing for "title year". */
    bare?: IndexerQuery
    lazy: boolean
    /** Keeps what the search gathered; omitted = nothing is kept. */
    gather?: Gather
    /** Ask only this site (a join): its copies are merged into `gather`'s pool. */
    only?: string
    /** Read what copies with silent names speak from their pages (see SearchOptions.audioFromPages). */
    audioFromPages?: 'opened' | 'all'
    /**
     * Asked only when the groups found nothing Auto may take, one spelling after the other, of the
     * sites that search by text (a site asked by IMDb id would answer the same thing again).
     */
    second?: readonly IndexerQuery[]
  },
  toRequest: (raw: RawRelease) => EnqueueRequest
): Promise<Ranking> {
  const gather = input.gather ?? newGather()
  let ranking = EMPTY
  const deadlineAt = kit.now() + SEARCH_BUDGET_MS
  // The same test the list is cut with, applied early: a copy of another title is not worth a details page.
  const accept = (title: string): boolean => input.keep({ ...UNLINKED, title })
  const look = {
    deadlineAt,
    gather,
    accept,
    ...(input.only === undefined ? {} : { only: input.only }),
    ...(input.audioFromPages ? { audioFromPages: input.audioFromPages } : {})
  }
  const rankPool = (): Ranking =>
    rankCandidates(
      kit,
      {
        target: input.target,
        releases: gather.pool.filter(input.keep),
        ids: gather.ids,
        runtimeMinutes: input.runtimeMinutes,
        originalLanguage: input.originalLanguage ?? null,
        ...(input.musicSeconds ? { musicSeconds: input.musicSeconds } : {}),
        ...(input.seasonEpisodes ? { seasonEpisodes: input.seasonEpisodes } : {}),
        ...(input.episodeMinutes ? { episodeMinutes: input.episodeMinutes } : {}),
        ...(input.years ? { years: input.years } : {}),
        ...(gather.wants ? { wants: gather.wants } : {}),
        ...(gather.languages ? { languages: gather.languages } : {}),
        ...(gather.version ? { version: gather.version } : {})
      },
      toRequest
    )
  const music = input.target.kind === 'song' || input.target.kind === 'album'
  for (const group of input.groups) {
    const found = await searchGroup(kit, group, { ...look, ...(input.bare ? { bare: input.bare } : {}) })
    gather.pool = mergeReleases(gather.pool, found)
    ranking = rankPool()
    if (input.lazy && (music ? ranking.safeId : ranking.bestId)) break
  }
  if (input.second && input.second.length > 0 && (!input.lazy || !ranking.bestId)) {
    gather.pool = mergeReleases(gather.pool, await searchGroup(kit, input.second, { ...look, textSitesOnly: true }))
    ranking = rankPool()
  }
  const [main] = input.groups
  if (main && input.only === undefined && !gather.settled && kit.now() < deadlineAt && ranking.candidates.filter((c) => c.ok).length < COPIES_ENOUGH) {
    const more = await searchGroup(kit, main, { ...look, ...(input.bare ? { bare: input.bare } : {}), backups: true })
    if (more.length > 0) {
      gather.pool = mergeReleases(gather.pool, more)
      ranking = rankPool()
    }
  }
  return ranking
}
