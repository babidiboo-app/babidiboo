// Torrent sites (slice: indexers). Prowlarr definitions feed (24 h refresh, try-next-address),
// the recommended-sites file, user accounts (credentials in secrets as "site:<definitionId>"),
// and searching every enabled site one request at a time per host. Cloudflare-protected sites go
// through ../cloudflare.
import * as cheerio from 'cheerio'
import { AppError } from '@shared/errors'
import { normalLanguage } from '@shared/tracks'
import type { CatalogEntry, ContentKind, IndexerAccount, RecommendedSites, SiteInfo } from '@shared/types'
import { transaction } from '../../db/database'
import { createPoliteClient, fetchTransport, type HttpRequest, type PoliteClient } from '../../http/polite'
import type { BuildsSource } from '../builds/source'
import { CheckNeededError, type CloudflareSolver } from '../cloudflare'
import type { ServiceDeps } from '../deps'
import { parseTitle } from '../releases/parse'
import { detailsLanguages, ytsLanguages, ytsTabOf } from './audio'
import { saysAudiobook } from '../books/audio'
import { buildRequests, categoryRoot, rootServes, findDownload, parseResponse, type Candidate, type SiteConfig } from './cardigann/execute'
import type { Definition } from './cardigann/definition'
import { unsupportedReason } from './cardigann/support'
import { createExt, EXT_ID, EXT_URL } from './ext'
import { createFeeds } from './feeds'
import { addressesToTry, applyTrials, createHealthStore, isDisabled, orderAddresses, recordFailure, recordSuccess, workingAfter, type Trial } from './health'
import { KNABEN_API, KNABEN_ID, searchKnaben } from './knaben'
import { login } from './login'
import { abortable, browserIdentityTransport, ChallengedError, createSender, DeadlineError, type Sender } from './sender'

export interface IndexerQuery {
  /** 'audiobook' = a book read aloud: sites file those under audio, apart from both books and music. */
  media: 'movie' | 'tv' | 'music' | 'book' | 'audiobook'
  /** Free text: "Dune Part Two 2024", "The Bear S02", "Linkin Park Meteora". */
  text: string
  imdbId?: string
  tmdbId?: number
  season?: number
  episode?: number
  artist?: string
  album?: string
  /** Books. */
  author?: string
  /**
   * What the title is (TMDB says so: Japanese animation is 'anime'). A site the recommended file lists
   * for a kind of thing is asked only when this holds that kind, however it was added; never for music.
   */
  content?: ContentKind[]
}

/** One search result, as the site gave it, before parsing and ranking. */
export interface RawRelease {
  title: string
  site: string
  definitionId: string
  private: boolean
  sizeBytes: number | null
  seeders: number | null
  leechers: number | null
  magnet: string | null
  torrentUrl: string | null
  infohash: string | null
  publishedAt: string | null
  /**
   * The languages the copy's page says it speaks (ISO 639-1), read only when its name says none and the
   * search asked for it (`SearchOptions.audioFromPages`). Absent = not read, or the page does not say it clearly.
   */
  audioLanguages?: string[]
  /**
   * The language the site is written in (ISO 639-1, from its definition: "fr" for C411, "en" for 1337x). A copy
   * that names no spoken language most likely speaks it or the title's own (releases/languageGuess). Absent = unknown
   * (search engines that gather many sites).
   */
  siteLanguage?: string
}

export interface IndexersService {
  recommended(): Promise<RecommendedSites>
  /** Every site a person can pick, sorted by name. */
  catalog(): Promise<CatalogEntry[]>
  accounts(): IndexerAccount[]
  /**
   * Adds (or updates) a site. A site that needs an account is only saved when logging in with these
   * details works; any site is only saved when its definition can be loaded and this app can run it.
   */
  saveAccount(input: { definitionId: string; credentials: Record<string, string>; enabled: boolean }): Promise<IndexerAccount>
  removeAccount(id: number): void
  /**
   * The enabled sites suited to that media, searched at the same time (one request at a time per host);
   * the backup ones only on demand (`SearchOptions.backups`). Answers with whatever the sites gave by the deadline: a site that fails, is slow,
   * or waits on a person's Cloudflare check is left out of this search, never fails it.
   */
  search(query: IndexerQuery, options?: SearchOptions): Promise<RawRelease[]>
}

export interface SearchOptions {
  /** Epoch ms (the service's clock) by which the answer is due; shared by every site. Each site is also capped at siteDeadlineMs. */
  deadlineAt?: number
  /** Ask only the site with this name (as shown to the person, or its definition's name), backup or not. Default: see `backups`. */
  site?: string
  /**
   * Called with a site's name when it is left out because its "I am human" check window is on
   * screen: its copies can join once the person passes it (SPEC: Cloudflare checks).
   */
  onWaiting?: (site: string) => void
  /**
   * Called once, before anything is asked, with the names of the sites this search really asks (switched
   * on, and carrying this kind of media). `onSiteOver` follows for each of them as its share ends:
   * 'empty' (it answered, and had no copy for this question), 'answered' (copies, a failure or no time
   * left: nothing more is coming from it in this search) or 'check' (left out until a person passes its
   * "I am human" check, so it has NOT answered).
   */
  onSites?: (names: string[]) => void
  onSiteOver?: (name: string, outcome: 'answered' | 'empty' | 'check') => void
  /**
   * Says whether a result is worth a closer look, by its title alone. A result whose download link
   * sits on a details page is only opened when this says yes: each page costs the site's pause
   * and the search's time, and a copy of some other title would be dropped anyway.
   */
  accept?: (title: string) => boolean
  /**
   * Read what each copy speaks from its page when its name does not say (SPEC › What a copy speaks). 'opened':
   * only from the details pages opened anyway for the download link (1337x, LimeTorrents), no extra request.
   * 'all': also YTS's film page, one request per film (it covers every copy of that film). Omitted: neither.
   */
  audioFromPages?: 'opened' | 'all'
  /**
   * Skip the sites whose request does not depend on the query text (YTS searches by IMDb id): a second wave of
   * other spellings would ask them exactly what the first wave already did.
   */
  textSitesOnly?: boolean
  /**
   * Ask the backup sites for this media, those the default leaves out. Nothing is asked when no other site is on:
   * the default search then asked the backups already.
   */
  backups?: boolean
}

export interface IndexersOptions {
  /** Where our recommended-sites file comes from (shared with the updater: one Tor for both). */
  builds: BuildsSource
  /** Client for requests that carry a Cloudflare clearance; its transport must be a browserIdentityTransport. */
  browserHttp?: PoliteClient
  sleep?: (ms: number) => Promise<void>
  now?: () => number
  /** Longest one site gets for one search. Default SITE_DEADLINE_MS. */
  siteDeadlineMs?: number
  /** Longest an address gets to answer the first page while another address is left to try. Default FIRST_ANSWER_MS. */
  firstAnswerMs?: number
  /** Refresh the feeds at start and every 24 h. Tests turn it off. Default true. */
  autoRefresh?: boolean
}

/** Longest one site gets for one search before the answer goes out without it. */
export const SITE_DEADLINE_MS = 20_000

/**
 * Results whose download link sits on a details page: only this many are opened per site. The
 * result list already says title, size and seeders, which is all the ranking reads, so the rows
 * worth a page are the best seeded of the titles the caller accepts; the rest of a long list
 * would only cost the site a request each and the search its time.
 */
export const DETAIL_PAGES_PER_SITE = 8

/**
 * A site's further result pages are asked for only while the pages so far hold fewer rows of the
 * media asked for than this. A site that pages with a pause between requests (1337x: 4 pages)
 * would otherwise spend its whole deadline on pages and have none left to open the details pages
 * that hold the links.
 */
export const ROWS_ENOUGH = 10

/** An address that has not answered a list page within this is given up on for this search when another address is left to try. */
export const FIRST_ANSWER_MS = 6_000
/** A trial of a non-preferred address gets less: it is only a look, the preferred address is right behind it. */
export const PROBE_FIRST_ANSWER_MS = 3_000
const REFRESH_EVERY_MS = 24 * 3_600_000

/** Sites whose film page lists what every copy of the film speaks (SPEC › What a copy speaks). */
const FILM_PAGE_SITES: Record<string, true> = { yts: true }
/**
 * Film pages read per site and search: the film asked for, and one namesake or sequel the title also
 * matched. A search by IMDb id brings one film; a title search can bring a dozen, most of them dropped later.
 */
export const FILM_PAGES_PER_SITE = 2
/** A film page's languages are kept this long: every spelling of a search, and the next search, asks YTS the same film. */
const FILM_PAGE_TTL_MS = 6 * 3_600_000

/**
 * Where a film page is asked for, in turn: the same page on the site's main address (the first one its definition
 * lists, where YTS's own data points), then on the address the search used. The search itself goes to YTS's API,
 * so the address it "used" is only the mirror the links were rewritten to, and a mirror can sit behind a check the
 * main address does not have.
 */
export function filmPageUrls(url: string, config: Pick<SiteConfig, 'def' | 'link'>): string[] {
  const main = config.def.links[0]
  if (!main || main === config.link || !url.startsWith(config.link)) return [url]
  return [main + url.slice(config.link.length), url]
}

/** The copy's name says nothing about its sound (no language, no MULTi, no VOSTFR): only then is its page worth reading for it. */
function nameIsSilent(title: string): boolean {
  const p = parseTitle(title)
  return (p.audioLanguages?.length ?? 0) === 0 && !p.multiAudio && !p.originalAudio
}

interface Site {
  id: string
  name: string
  private: boolean
  credentials: Record<string, string>
  /** What our recommended-sites file says the site carries; null for a user's own account. */
  carries: Pick<SiteInfo, 'music' | 'video' | 'books'> | null
}

interface AccountRow {
  id: number
  definition_id: string
  name: string
  private: number
  enabled: number
}

const toAccount = (row: AccountRow): IndexerAccount => ({
  id: row.id,
  definitionId: row.definition_id,
  name: row.name,
  enabled: row.enabled === 1,
  private: row.private === 1
})

/**
 * Rows of the kind of media asked for; rows whose category is unknown or "other" stay. For an audiobook those
 * must say they are one: the same words also find the e-book.
 */
function ofMedia(candidates: readonly Candidate[], media: IndexerQuery['media']): Candidate[] {
  return candidates.filter((c) => {
    const root = categoryRoot(c.category)
    if (rootServes(root, media)) return true
    return (root === null || root === 'other') && (media !== 'audiobook' || saysAudiobook(c.title))
  })
}

const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** Sites read by code of our own: they have no Prowlarr definition. */
const OWN_SITES: ReadonlySet<string> = new Set([KNABEN_ID, EXT_ID])

/** What one site gave a search: its copies, or why it gave none (`problem`, for the log). */
interface SiteAnswer {
  releases: RawRelease[]
  problem: string | null
}

/** "movie, tt0173840", "tv S02E05, tmdb 136315": what was asked beside the text, for the log. */
function describeQuery(q: IndexerQuery): string {
  const se = q.season === undefined ? '' : ` S${String(q.season).padStart(2, '0')}${q.episode === undefined ? '' : `E${String(q.episode).padStart(2, '0')}`}`
  const ids = [q.imdbId, q.tmdbId === undefined ? undefined : `tmdb ${q.tmdbId}`].filter(Boolean).join(', ')
  return `${q.media}${se}${ids ? `, ${ids}` : ''}${q.content?.length ? `, ${q.content.join(', ')}` : ''}`
}

export function createIndexersService(deps: ServiceDeps, cloudflare: CloudflareSolver, options: IndexersOptions): IndexersService {
  const { db, http, settings } = deps
  const now = options.now ?? Date.now
  const siteDeadlineMs = options.siteDeadlineMs ?? SITE_DEADLINE_MS
  const firstAnswerMs = options.firstAnswerMs ?? FIRST_ANSWER_MS
  const browserHttp = options.browserHttp ?? createPoliteClient({ transport: browserIdentityTransport(fetchTransport) })
  const sender: Sender = createSender({ http, browserHttp, cloudflare, sleep: options.sleep, now })
  const feeds = createFeeds({ db, http, builds: options.builds, now })
  const health = createHealthStore(db)
  const searchExt = createExt(now)
  /** Film page address → what each of its copies speaks (see readFilmPages). */
  const filmPageCache = new Map<string, { at: number; languages: Map<string, string[]> }>()

  const accountRows = (): AccountRow[] => db.prepare('SELECT id, definition_id, name, private, enabled FROM indexer_accounts ORDER BY id').all() as unknown as AccountRow[]

  function credentialsOf(definitionId: string): Record<string, string> {
    const raw = settings.siteSecret(definitionId)
    if (!raw) return {}
    try {
      const parsed: unknown = JSON.parse(raw)
      return typeof parsed === 'object' && parsed !== null ? Object.fromEntries(Object.entries(parsed).map(([k, v]) => [k, String(v)])) : {}
    } catch {
      return {}
    }
  }

  /** Our sites for one kind of thing (Nyaa for anime): part of the recommended set; `takesPart` keeps them out of every other search. */
  const contentSites = () => (feeds.recommended().contents ?? []).flatMap((c) => c.sites)

  const backupSites = () => feeds.recommended().backups ?? []

  /** Whether the site is asked for this media only when the others found too little, however it was added. */
  const isBackup = (site: Site, media: IndexerQuery['media']): boolean => backupSites().some((b) => b.id === site.id && b.media.includes(media))

  /** Sites to ask: our recommended set (unless switched off) plus the enabled accounts, each once. */
  function sitesFor(): Site[] {
    const sites = new Map<string, Site>()
    if (settings.get().sites.useRecommended) {
      for (const s of feeds.recommended().sites) sites.set(s.id, { id: s.id, name: s.name, private: false, credentials: {}, carries: s })
      for (const { id, name, media } of backupSites()) {
        if (sites.has(id)) continue
        const carries = { music: media.includes('music'), video: media.includes('movie') || media.includes('tv'), books: media.includes('book') || media.includes('audiobook') }
        sites.set(id, { id, name, private: false, credentials: {}, carries })
      }
      for (const s of contentSites()) sites.set(s.id, { id: s.id, name: s.name, private: false, credentials: {}, carries: null })
    }
    for (const row of accountRows()) {
      if (row.enabled === 1) sites.set(row.definition_id, { id: row.definition_id, name: row.name, private: row.private === 1, credentials: credentialsOf(row.definition_id), carries: null })
    }
    return [...sites.values()]
  }

  /** The rows of one address, and how it answered. `firstAnswerMs`: give up (so the next address is tried) when the first page takes longer. */
  async function searchOneAddress(
    site: Site,
    config: SiteConfig,
    query: IndexerQuery,
    signal: AbortSignal,
    look: Pick<SearchOptions, 'accept' | 'audioFromPages'>,
    trial: { probe: boolean; firstAnswerMs: number | null }
  ): Promise<{ releases: RawRelease[]; ms: number; challenged: boolean }> {
    const { def } = config
    const target = { name: def.name, delaySeconds: def.requestDelay, encoding: def.encoding, ...(trial.probe ? { probe: true } : {}) }
    const cookie = def.login ? await login(config, bound(signal)) : ''
    const requests = buildRequests(config, query)
    const candidates: Candidate[] = []
    let answered = 0
    let firstError: unknown = null
    const times: number[] = []
    let challenged = false
    for (const built of requests) {
      if (signal.aborted) break
      const headers = { ...built.headers }
      const cookies = [headers.cookie, cookie].filter(Boolean).join('; ')
      if (cookies) headers.cookie = cookies
      const request: HttpRequest = { url: built.url, method: built.method, headers, body: built.body }
      const capped = answered === 0 && trial.firstAnswerMs !== null
      const own = new AbortController()
      const stop = (): void => own.abort()
      signal.addEventListener('abort', stop, { once: true })
      const timer = capped ? setTimeout(stop, trial.firstAnswerMs!) : null
      // A check page is the address answering: its window gets the search's time, not the first-answer limit.
      // Dropping the address there would open the same site's check at the next address, one window after another.
      try {
        const res = await sender.send({ ...target, onCheck: () => clearTimeout(timer ?? undefined) }, request, capped ? own.signal : signal)
        candidates.push(...parseResponse(config, built.kind, res.text, query))
        answered++
        times.push(res.ms)
        challenged ||= res.challenged
        if (ofMedia(candidates, query.media).length >= ROWS_ENOUGH) break
      } catch (error) {
        // Only the first page's time was capped: out of patience with this address, not out of time.
        if (error instanceof DeadlineError && capped && !signal.aborted) {
          firstError ??= new AppError('NETWORK', `${def.name} answered too slowly at ${new URL(config.link).host}`)
          break
        }
        firstError ??= error
        // The site's other paths would only meet the same check, and no time left means no more requests.
        if (error instanceof CheckNeededError || error instanceof ChallengedError || error instanceof DeadlineError) break
      } finally {
        if (timer) clearTimeout(timer)
        signal.removeEventListener('abort', stop)
      }
    }
    if (answered === 0) throw firstError ?? (signal.aborted ? new DeadlineError() : new AppError('NETWORK', `${def.name} has no search address`))
    const releases = await releasesFrom(site, config, query, candidates, cookie, signal, look)
    return { releases, ms: Math.round(times.reduce((sum, t) => sum + t, 0) / times.length), challenged }
  }

  /**
   * Drops rows from other kinds of media, opens details pages for the best rows that need one, maps to RawRelease.
   * With `audioFromPages` it also notes what each copy whose name is silent speaks: from the details page it opened
   * anyway and, for a site whose film page lists every copy's language (YTS), from that page.
   */
  async function releasesFrom(
    site: Site,
    config: SiteConfig,
    query: IndexerQuery,
    candidates: Candidate[],
    cookie: string,
    signal: AbortSignal,
    { accept, audioFromPages }: Pick<SearchOptions, 'accept' | 'audioFromPages'>
  ): Promise<RawRelease[]> {
    const sender = bound(signal)
    const target = { name: config.def.name, delaySeconds: config.def.requestDelay, encoding: config.def.encoding }
    const filmPages = audioFromPages === 'all' && FILM_PAGE_SITES[config.def.id] === true
    // Film page → the copies of that film whose language it can tell.
    const films = new Map<string, RawRelease[]>()
    // A site's result pages overlap when its listing shifts between two requests: one row, one page to open.
    const listed = new Set<string>()
    const wanted = ofMedia(candidates, query.media).filter((c) => !c.downloadPage || (!listed.has(c.downloadPage) && listed.add(c.downloadPage)))
    wanted.sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0))
    const out: RawRelease[] = []
    const siteLanguage = normalLanguage(config.def.language)
    let opened = 0
    for (const c of wanted) {
      let { magnet, torrentUrl } = c
      let spoken: string[] | null = null
      if (!magnet && !torrentUrl && !c.infohash && c.downloadPage) {
        if (accept && !accept(c.title)) continue
        if (opened >= DETAIL_PAGES_PER_SITE) continue
        // Out of time: the rows that already have a link are kept, the rest are dropped.
        if (signal.aborted) break
        opened++
        try {
          const page = await sender.send(target, { url: c.downloadPage, headers: cookie ? { cookie } : {} })
          const link = findDownload(config, page.text)
          if (link?.startsWith('magnet:')) magnet = link
          else torrentUrl = link
          if (audioFromPages && nameIsSilent(c.title)) spoken = detailsLanguages(page.text)
        } catch (error) {
          if (error instanceof DeadlineError || error instanceof CheckNeededError) break
          continue
        }
      }
      if (torrentUrl?.startsWith('magnet:')) {
        magnet ??= torrentUrl
        torrentUrl = null
      }
      const infohash = c.infohash ?? (magnet ? (/xt=urn:btih:([0-9a-z]{32,40})/i.exec(magnet)?.[1]?.toLowerCase() ?? null) : null)
      if (!magnet && !torrentUrl && !infohash) continue
      const release: RawRelease = {
        title: c.title,
        site: site.name,
        definitionId: site.id,
        private: site.private,
        sizeBytes: c.sizeBytes,
        seeders: c.seeders,
        leechers: c.leechers,
        magnet,
        torrentUrl,
        infohash,
        publishedAt: c.publishedAt,
        ...(siteLanguage ? { siteLanguage } : {}),
        ...(spoken ? { audioLanguages: spoken } : {})
      }
      out.push(release)
      if (filmPages && c.detailsPage && nameIsSilent(c.title) && (!accept || accept(c.title))) films.set(c.detailsPage, [...(films.get(c.detailsPage) ?? []), release])
    }
    if (films.size > 0) await readFilmPages(target, config, films, sender, signal)
    return out
  }

  /**
   * YTS: what each copy speaks, from its film page (one page covers every copy of the film). At most
   * FILM_PAGES_PER_SITE films per search, the best shared first, one request at a time at the site's pace; a page
   * read in the last FILM_PAGE_TTL_MS is not asked again (each spelling of a search asks YTS the same film).
   * The page is asked of the site's main address first, then of the address the search used (see filmPageUrls).
   */
  async function readFilmPages(
    target: { name: string; delaySeconds?: number; encoding?: string },
    config: SiteConfig,
    films: Map<string, RawRelease[]>,
    sender: Sender,
    signal: AbortSignal
  ): Promise<void> {
    const ranked = [...films.entries()].sort(([, a], [, b]) => Math.max(...b.map((r) => r.seeders ?? 0)) - Math.max(...a.map((r) => r.seeders ?? 0)))
    pages: for (const [url, copies] of ranked.slice(0, FILM_PAGES_PER_SITE)) {
      let tabs = filmPageCache.get(url)
      if (!tabs || now() - tabs.at > FILM_PAGE_TTL_MS) {
        tabs = undefined
        for (const address of filmPageUrls(url, config)) {
          if (signal.aborted) break pages
          try {
            const languages = ytsLanguages((await sender.send(target, { url: address })).text)
            if (languages.size > 0) {
              tabs = { at: now(), languages }
              break
            }
            console.warn(`[indexers] ${target.name} film page ${new URL(address).host}: no language found on it`)
          } catch (error) {
            console.warn(`[indexers] ${target.name} film page ${new URL(address).host}: not read (${errorText(error)})`)
            // No time left: the copies keep "unknown". A check or any other failure: the next address is asked.
            if (error instanceof DeadlineError) break pages
          }
        }
        // Read nowhere: this film's copies keep "unknown", the next film is still asked.
        if (!tabs) continue
        filmPageCache.set(url, tabs)
      }
      const labels = [...tabs.languages.keys()]
      for (const copy of copies) {
        const tab = ytsTabOf(copy.title, labels)
        const spoken = tab === null ? undefined : tabs.languages.get(tab)
        if (spoken) copy.audioLanguages = spoken
      }
    }
  }

  /** The site is called `name` by the person, or by its definition (the name the check window carries). */
  const isNamed = (site: Site, name: string): boolean => {
    const wanted = name.toLowerCase()
    return site.name.toLowerCase() === wanted || feeds.definition(site.id)?.name.toLowerCase() === wanted
  }

  /** Sender whose requests stop once `signal` fires. */
  const bound = (signal: AbortSignal): Sender => ({ send: (target, request) => sender.send(target, request, signal) })

  /** One site, one round: each listed address in turn until one answers. Never throws: a failure is the answer's `problem`. */
  async function searchSite(site: Site, query: IndexerQuery, signal: AbortSignal, { onWaiting, accept, audioFromPages }: SearchOptions): Promise<SiteAnswer> {
    const before = health.get(site.id)
    const trials: Trial[] = []
    let links: string[] = []
    try {
      let releases: RawRelease[]
      let url: string
      if (site.id === KNABEN_ID) {
        url = KNABEN_API
        releases = await abortable(searchKnaben(http, query, site.name), signal)
      } else if (site.id === EXT_ID) {
        url = EXT_URL
        releases = await searchExt(bound(signal), query, { siteName: site.name, ...(accept ? { accept } : {}) })
      } else {
        const def = feeds.definition(site.id)
        if (!def) throw new AppError('NOT_FOUND', `No definition for ${site.name}`)
        links = def.links
        const plan = addressesToTry(links, before, now())
        if (plan.urls.length === 0) throw new AppError('NOT_FOUND', `${site.name} lists no address`)
        let failure: unknown = null
        let found: { url: string; releases: RawRelease[] } | null = null
        for (const [i, link] of plan.urls.entries()) {
          const probe = link === plan.probe
          const lastOne = i === plan.urls.length - 1
          // An address behind a check is waited for: giving up on it for being slow would open the
          // check of the next address, and the person would be asked to tick again for the same site.
          const behindCheck = before.addresses[link]?.challenged === true
          try {
            const got = await searchOneAddress(site, { def, link, values: site.credentials }, query, signal, { accept, ...(audioFromPages ? { audioFromPages } : {}) }, {
              probe,
              firstAnswerMs: probe ? Math.min(PROBE_FIRST_ANSWER_MS, firstAnswerMs) : lastOne || behindCheck ? null : firstAnswerMs
            })
            trials.push({ url: link, ms: got.ms, ...(got.challenged ? { challenged: true as const } : {}) })
            found = { url: link, releases: got.releases }
            break
          } catch (error) {
            failure = error
            // Running out of the search's time says nothing about the address; a check is not a failure either.
            if (error instanceof CheckNeededError || error instanceof ChallengedError) trials.push({ url: link, challenged: true })
            else if (!(error instanceof DeadlineError) && !signal.aborted) trials.push({ url: link, failed: true })
            // A check page is the site answering, so its other addresses would only ask the same question; and no time left means no more tries.
            if (error instanceof CheckNeededError || signal.aborted) break
          }
        }
        if (!found) throw failure
        ;({ url, releases } = found)
        const learned = applyTrials(before, links, trials, now())
        health.save(site.id, recordSuccess(learned, workingAfter(learned, links, url, url === plan.probe), now()))
        return { releases, problem: null }
      }
      health.save(site.id, recordSuccess(before, url, now()))
      return { releases, problem: null }
    } catch (error) {
      // Waiting on a person's check, or running out of the search's time, says nothing about the
      // site being broken: the next search simply asks again. (Only real failures switch a site off.)
      const learned = trials.length > 0 ? applyTrials(before, links, trials, now()) : before
      if (error instanceof CheckNeededError) {
        if (learned !== before) health.save(site.id, learned)
        if (error.reason === 'shown') onWaiting?.(error.site)
        return { releases: [], problem: `waits for its check (${error.reason})` }
      }
      if (error instanceof DeadlineError) {
        if (learned !== before) health.save(site.id, learned)
        return { releases: [], problem: 'out of time' }
      }
      health.save(site.id, recordFailure(learned, errorText(error), now()))
      return { releases: [], problem: signal.aborted ? `out of time (${errorText(error)})` : errorText(error) }
    }
  }

  /** The name a check window and a join carry: the definition's, else the site's own. */
  const labelOf = (site: Site): string => feeds.definition(site.id)?.name ?? site.name

  /** Whether this search asks the site at all: not switched off, and it carries this kind of media. */
  function takesPart(site: Site, query: IndexerQuery): boolean {
    if (isDisabled(health.get(site.id), now())) return false
    const kinds = (feeds.recommended().contents ?? []).filter((c) => c.sites.some((s) => s.id === site.id)).map((c) => c.kind)
    if (kinds.length > 0 && (query.media === 'music' || !kinds.some((kind) => query.content?.includes(kind)))) return false
    if (site.carries) {
      const { music, video, books = true } = site.carries
      const carried = { music, book: books, audiobook: music || books, movie: video, tv: video }
      if (!carried[query.media]) return false
    }
    if (site.id === KNABEN_ID) return true
    if (site.id === EXT_ID) return query.media !== 'music'
    const def = feeds.definition(site.id)
    // No definition: searchSite records the failure.
    if (!def) return true
    const roots = def.categorymappings.map((m) => categoryRoot(m.cat)).filter((root) => root !== null)
    return roots.length === 0 || roots.some((root) => rootServes(root, query.media))
  }

  /** Whether the site's request carries the query text at all (YTS asks by IMDb id when it has one). */
  function readsText(site: Site, query: IndexerQuery): boolean {
    const def = feeds.definition(site.id)
    const link = def?.links[0]
    if (!def || !link) return true
    try {
      const config = { def, link, values: site.credentials }
      const other = { ...query, text: `${query.text} other` }
      return JSON.stringify(buildRequests(config, query)) !== JSON.stringify(buildRequests(config, other))
    } catch {
      return true
    }
  }

  /** One site's share of a search: its own deadline, then whatever it has gathered, and how long it took. */
  async function searchWithin(site: Site, query: IndexerQuery, options: SearchOptions): Promise<SiteAnswer & { ms: number }> {
    const started = now()
    let check = false
    let empty = false
    const timeLeft = Math.min(siteDeadlineMs, options.deadlineAt === undefined ? Infinity : options.deadlineAt - now())
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.max(timeLeft, 0))
    try {
      if (timeLeft <= 0) return { releases: [], problem: 'no time left', ms: 0 }
      const answer = await searchSite(site, query, controller.signal, {
        ...options,
        onWaiting: (name) => {
          check = true
          options.onWaiting?.(name)
        }
      })
      empty = answer.releases.length === 0 && answer.problem === null
      return { ...answer, ms: now() - started }
    } finally {
      clearTimeout(timer)
      options.onSiteOver?.(labelOf(site), check ? 'check' : empty ? 'empty' : 'answered')
    }
  }

  /** The definition of a site about to be added; fetched now when this copy of the app has never seen it. */
  async function definitionFor(entry: CatalogEntry): Promise<Definition> {
    let def = feeds.definition(entry.id)
    if (!def) {
      await feeds.refresh([entry.id])
      def = feeds.definition(entry.id)
    }
    if (!def) throw new AppError('NETWORK', `Could not load ${entry.name}`)
    return def
  }

  /** One request to a site with these details; only what a wrong login would break is judged. */
  async function probe(config: SiteConfig): Promise<void> {
    const { def, link } = config
    const target = { name: def.name, delaySeconds: def.requestDelay, encoding: def.encoding }
    const cookie = def.login ? await login(config, sender) : ''
    const headers: Record<string, string> = cookie ? { cookie } : {}
    const test = def.login?.test
    if (test?.path && test.selector) {
      const res = await sender.send(target, { url: new URL(test.path.replace(/^\/+/, ''), link).toString(), headers })
      if (cheerio.load(res.text)(test.selector).length === 0) throw new AppError('FORBIDDEN', `${def.name} did not accept the login`)
      return
    }
    const query: IndexerQuery = { media: 'movie', text: '' }
    const [built] = buildRequests(config, query)
    if (!built) throw new AppError('NOT_FOUND', `${def.name} has no search address`)
    const sent = { ...built.headers }
    const cookies = [sent.cookie, cookie].filter(Boolean).join('; ')
    if (cookies) sent.cookie = cookies
    const res = await sender.send(target, { url: built.url, method: built.method, headers: sent, body: built.body })
    parseResponse(config, built.kind, res.text, query)
  }

  /** Logs in and searches once on the first address that answers. Throws FORBIDDEN when the site refuses the details. */
  async function checkLogin(def: Definition, values: Record<string, string>): Promise<void> {
    let failure: unknown = new AppError('NOT_FOUND', `${def.name} lists no address`)
    for (const link of orderAddresses(def.links, health.get(def.id))) {
      try {
        await probe({ def, link, values })
        return
      } catch (error) {
        // A Cloudflare check that needs a person is not a wrong login: the window is up, and Check and save works again once it is passed.
        if (error instanceof CheckNeededError) {
          if (error.reason === 'shown' || error.reason === 'busy') throw new AppError('SERVICE_BUSY', error.message, { cause: error })
          throw new AppError('NOT_IMPLEMENTED', error.message, { cause: error })
        }
        if (error instanceof AppError && (error.code === 'FORBIDDEN' || error.code === 'NOT_IMPLEMENTED')) throw error
        if (error instanceof AppError && /^HTTP (401|403) /.test(error.message)) throw new AppError('FORBIDDEN', `${def.name} did not accept the details`, { cause: error })
        failure = error
      }
    }
    throw failure
  }

  if (options.autoRefresh !== false) {
    const refresh = (): void => {
      const ids = new Set([...[...feeds.recommended().sites, ...contentSites(), ...backupSites()].map((s) => s.id), ...accountRows().map((r) => r.definition_id)])
      void feeds.refresh([...ids].filter((id) => !OWN_SITES.has(id))).catch(() => undefined)
    }
    refresh()
    setInterval(refresh, REFRESH_EVERY_MS).unref()
  }

  return {
    recommended: () => Promise.resolve(feeds.recommended()),

    catalog: () => Promise.resolve(feeds.catalog()),

    accounts: () => accountRows().map(toAccount),

    async saveAccount({ definitionId, credentials, enabled }) {
      const entry = feeds.catalog().find((e) => e.id === definitionId)
      if (!entry) throw new AppError('INVALID_REQUEST', `Unknown site: ${definitionId}`)
      const kept: Record<string, string> = {}
      for (const field of entry.fields) {
        const value = credentials[field.name]?.trim() ?? ''
        if (value === '' && !field.optional) throw new AppError('INVALID_REQUEST', `${field.label} is required`)
        if (value !== '') kept[field.name] = value
      }
      if (!OWN_SITES.has(definitionId)) {
        const def = await definitionFor(entry)
        const unsupported = unsupportedReason(def)
        if (unsupported) throw new AppError('NOT_IMPLEMENTED', `${entry.name}: ${unsupported}`)
        if (entry.privacy !== 'public') await checkLogin(def, kept)
      }
      const account = transaction(db, () => {
        db.prepare(
          `INSERT INTO indexer_accounts (definition_id, name, private, enabled, secret_name, added_at) VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT (definition_id) DO UPDATE SET name = excluded.name, private = excluded.private, enabled = excluded.enabled`
        ).run(definitionId, entry.name, entry.privacy === 'public' ? 0 : 1, enabled ? 1 : 0, `site:${definitionId}`, new Date(now()).toISOString())
        settings.setSiteSecret(definitionId, JSON.stringify(kept))
        return toAccount(db.prepare('SELECT id, definition_id, name, private, enabled FROM indexer_accounts WHERE definition_id = ?').get(definitionId) as unknown as AccountRow)
      })
      deps.events.emit('indexers.accountSaved', account)
      return account
    },

    removeAccount(id) {
      const row = accountRows().find((r) => r.id === id)
      if (!row) throw new AppError('NOT_FOUND', `No account ${id}`)
      transaction(db, () => {
        db.prepare('DELETE FROM indexer_accounts WHERE id = ?').run(id)
        settings.setSiteSecret(row.definition_id, null)
      })
    },

    async search(query, searchOptions = {}) {
      const { site: only, backups = false, textSitesOnly = false } = searchOptions
      const able = sitesFor().filter((site) => (only === undefined || isNamed(site, only)) && takesPart(site, query))
      const first = only === undefined ? able.filter((site) => !isBackup(site, query.media)) : able
      // With no other site on, the backups are the search.
      const chosen = !backups ? (first.length > 0 ? first : able) : first.length > 0 ? able.filter((site) => !first.includes(site)) : []
      if (backups && chosen.length === 0) return []
      const asked = chosen.filter((site) => !textSitesOnly || readsText(site, query))
      searchOptions.onSites?.(asked.map(labelOf))
      const perSite = await Promise.all(asked.map((site) => searchWithin(site, query, searchOptions)))
      // One line per search: which site answered what, how fast, and why the others gave nothing (SPEC: Log file).
      const each = asked.map((site, i) => {
        const { releases, problem, ms } = perSite[i]!
        const took = `${(ms / 1000).toFixed(1)} s`
        return problem === null ? `${site.name} ${releases.length} in ${took}` : `${site.name} none in ${took}: ${problem}`
      })
      console.info(`[indexers] ${backups ? 'backups: ' : ''}"${query.text}" (${describeQuery(query)}): ${each.length > 0 ? each.join('; ') : 'no site takes part'}`)
      return perSite.flatMap((answer) => answer.releases)
    }
  }
}
