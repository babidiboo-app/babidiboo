// Music catalog (slice: music-catalog). Search, artist, browse, song and album, built from
// MusicBrainz and ListenBrainz called from the user's own computer, through the shared PoliteClient
// plus a fixed pace (MusicBrainz at most one request a second) and a one-day disk cache.
// Written for babidiboo from its own spike (spikes/music-search); there is no server of ours.
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { AppError, isAppError } from '@shared/errors'
import type { AlbumKind, AlbumsLike, AlbumView, ArtistRow, ArtistTab, ArtistView, BrowseSort, BrowseView, ImportLine, ImportMatch, MusicRecommended, MusicSearch, SongKind, SongView } from '@shared/types'
import { openDatabase, type Db } from '../../db/database'
import type { ServiceDeps } from '../deps'
import { addGroups, addReleases, artistView, browse as browseModel, buildModel, emptyGathered, groupPageUrl, releasePageUrl, type ArtistModel, type GroupPage, type ReleasePage } from './artist'
import { CACHE_TTL_MS, createHttpCache } from './cache'
import { createMusicHttp, TRACE, withInit, type FetchInit, type MusicHttp } from './client'
import { albumDetails, songDetails } from './details'
import { createImageSource } from './images'
import { matchImport } from './importMatch'
import { popularity, recordingPlays, topRecordings } from './listenbrainz'
import { loadHistory } from './marks'
import { MB, type MbArtist } from './musicbrainz'
import { createPacer, type Rank } from './pacer'
import { albumsLike, recommend, similarArtists } from './recommend'
import { search } from './search'
import { artistTracklists, type ReleaseTracklist } from './tracklists'

export type { ReleaseTracklist } from './tracklists'

export interface MusicCatalog {
  /**
   * The music screens show one page at a time: a new page drops the requests the previous one still
   * had waiting or under way (they would only delay it). Returns the new page's signal, for the calls below.
   */
  openPage(): AbortSignal
  /** Resolves with the whole answer; emits music.searchProgress each time a section arrives before that. */
  search(query: string, signal?: AbortSignal): Promise<MusicSearch>
  /**
   * Resolves with the full page; may emit music.artistProgress snapshots while loading. The page
   * gathers only while it is on screen: once `signal` aborts (another page opened) its loading
   * pauses, waiting requests and the one under way included, and the next visit resumes it where it
   * stopped. Without a signal the page counts as on screen until the next openPage().
   */
  artist(id: string, signal?: AbortSignal): Promise<ArtistView>
  /**
   * Artist `id`'s page now shows `tab` (it opens on Popular): what that tab waits for goes ahead of
   * the rest of the page's gathering, requests already waiting included.
   */
  artistTab(id: string, tab: ArtistTab): void
  browse(input: {
    artistId: string
    tab: 'albums' | 'songs'
    sort: BrowseSort
    hiddenKinds: (SongKind | AlbumKind)[]
    offset: number
  }): Promise<BrowseView>
  /** Resolves with the whole page; emits music.songProgress first, once the recording itself is known. */
  song(id: string, signal?: AbortSignal): Promise<SongView>
  album(id: string, signal?: AbortSignal): Promise<AlbumView>
  /** The tab before any search (SPEC "Before any search"); emits music.recommendedProgress as its parts arrive. */
  recommended(signal?: AbortSignal): Promise<MusicRecommended>
  /** An artist page's "Similar artists", for the page on screen. */
  similarArtists(id: string): Promise<ArtistRow[]>
  /** An album page's "Albums from artists like this one"; emits music.albumsLikeProgress as albums arrive. */
  albumsLike(artistId: string): Promise<AlbumsLike>
  /** Every official release of the artist's albums and EPs with its tracklist (see tracklists.ts), for Auto's "albums with these songs". */
  tracklists(artistId: string): Promise<ReleaseTracklist[]>
}

/** What the app builds: the catalog plus the picture source of the babi-img:// protocol, and the import matcher. */
export interface MusicCatalogService extends MusicCatalog {
  /** Source "music" of the babi-img:// protocol: `cover/<album id>` and `artist/<artist id>`. */
  image(path: string): Promise<Response | null>
  /** "Import from another service": the catalog's song or album for one line of another service's export. */
  matchImport(line: ImportLine): Promise<ImportMatch>
}

export interface MusicCatalogOptions {
  /** Where the one-day cache lives. Default: a file under the app's user-data folder. */
  cacheDb?: Db
  now?: () => number
  sleep?: (ms: number) => Promise<void>
}

/** Artists kept assembled in memory, so scrolling the Albums and Songs tabs never re-reads the cache. */
const KEEP_ARTISTS = 6
/**
 * Pauses before asking MusicBrainz again for a release page it failed to answer (an error, no
 * answer at all). "Busy" is not retried here: the client already waited it out for 5 minutes.
 */
export const GATHER_PATIENCE_MS = [30_000, 60_000, 120_000]

/** Below a page's own requests (search, song and album 1, an artist page loading 0). */
export const PICTURE_PRIORITY = -1
/**
 * The part of an artist page on screen, ahead of the rest of its gathering (0): the first page of
 * the artist's releases when Popular is made from it, or on the Albums tab the album list.
 */
export const ON_SCREEN_PRIORITY = 0.5
/** A page's "like this" section: after the page's own requests, ahead of its pictures. */
export const LIKE_PRIORITY = -0.5
/**
 * "Import from another service" matching one line after another: after everything a page asks,
 * its pictures included, so browsing while an import is matched stays as quick as without it.
 */
export const IMPORT_PRIORITY = -2

export function createMusicCatalog(deps: ServiceDeps, options: MusicCatalogOptions = {}): MusicCatalogService {
  const { now = Date.now, sleep = delay } = options
  const openCache = (): Db => {
    if (options.cacheDb) return options.cacheDb
    const dir = join(deps.paths.userData, 'cache')
    mkdirSync(dir, { recursive: true })
    return openDatabase(join(dir, 'music.sqlite'))
  }
  const http: MusicHttp = createMusicHttp({
    http: deps.http,
    cache: createHttpCache(openCache, now),
    pacer: createPacer({ now, sleep }),
    now,
    onBusy: (busy) => deps.events.emit('music.busy', { busy })
  })
  // A search, a song or an album is something the user is waiting on right now: it goes ahead of an
  // artist page that is still loading in the background.
  const asked = (signal?: AbortSignal): MusicHttp => withInit(http, { priority: 1, signal, traceTag: pageTag(signal) })
  const history = () => loadHistory(deps.db)
  let page = new AbortController()
  // Page numbers, for the trace lines only (the e2e runs tell each page's requests apart with them).
  const pageNumbers = new WeakMap<AbortSignal, number>()
  let pageCount = 0
  const pageTag = (signal?: AbortSignal): string => (signal ? `page ${pageNumbers.get(signal) ?? '?'}` : 'no page')
  // Pictures go after every request of a page (an artist page loading in the background included) and
  // are dropped with the page that showed them: a left page's pictures would hold MusicBrainz (one
  // request a second) and the Cover Art Archive (one every two seconds) for the page now on screen.
  const forPictures = (): MusicHttp => withInit(http, { priority: PICTURE_PRIORITY, signal: page.signal, traceTag: 'picture' })
  // A page's "like this" section belongs to the page on screen: dropped with it, never ahead of it.
  const forLike = (): MusicHttp => withInit(http, { priority: LIKE_PRIORITY, signal: page.signal, traceTag: pageTag(page.signal) })
  const pictures: MusicHttp = {
    get: (url, init) => forPictures().get(url, init),
    json: <T>(url: string, init?: FetchInit) => forPictures().json<T>(url, init),
    jsonWithSource: <T>(url: string, init?: FetchInit) => forPictures().jsonWithSource<T>(url, init)
  }

  // ── which artist page is on screen ───────────────────────────────────
  // An artist page left half-gathered pauses: its requests would hold MusicBrainz's one-a-second
  // line (a release page with track lists takes 4-12 s) for the page the user opened next.
  /** The artist page on screen and the signal that aborts once the user leaves it; null elsewhere. */
  let shown: { id: string; signal: AbortSignal } | null = null
  const awaitingScreen = new Set<{ id: string; resume: (signal: AbortSignal) => void }>()
  /** Per artist still gathering: paints what it has, for a visit that comes back to it. */
  const repaint = new Map<string, () => void>()
  /** Per artist still gathering: the ranks of Popular's first releases page and of the album list, moved by the tab on screen. */
  const tabRanks = new Map<string, { popular: Rank; albums: Rank }>()

  /** Artist `id`'s page shows `tab`: the requests that tab waits for move up, waiting or not yet asked. */
  function lookAt(id: string, tab: ArtistTab): void {
    const ranks = tabRanks.get(id)
    if (!ranks) return
    ranks.albums.priority = tab === 'albums' ? ON_SCREEN_PRIORITY : 0
    ranks.popular.priority = tab === 'albums' ? 0 : ON_SCREEN_PRIORITY
  }

  function show(id: string, signal: AbortSignal): void {
    shown = { id, signal }
    signal.addEventListener(
      'abort',
      () => {
        if (shown?.signal === signal) shown = null
      },
      { once: true }
    )
    repaint.get(id)?.()
    for (const w of awaitingScreen) {
      if (w.id !== id) continue
      awaitingScreen.delete(w)
      w.resume(signal)
    }
  }

  /** Resolves with the page's signal once artist `id` is on screen. */
  function onScreen(id: string): Promise<AbortSignal> {
    if (shown?.id === id && !shown.signal.aborted) return Promise.resolve(shown.signal)
    const { promise, resolve } = Promise.withResolvers<AbortSignal>()
    awaitingScreen.add({ id, resume: resolve })
    return promise
  }

  /** The client for artist `id`'s gathering: a request dropped because the page was left waits for the next visit and asks again. */
  function whileShown(id: string): MusicHttp {
    const ask = async <T>(call: (net: MusicHttp) => Promise<T>): Promise<T> => {
      for (;;) {
        const signal = await onScreen(id)
        try {
          return await call(withInit(http, { signal, traceTag: pageTag(signal) }))
        } catch (error) {
          if (!(signal.aborted && isAppError(error) && error.code === 'CANCELLED')) throw error
        }
      }
    }
    return {
      get: (url, init) => ask((net) => net.get(url, init)),
      json: <T>(url: string, init?: FetchInit) => ask((net) => net.json<T>(url, init)),
      jsonWithSource: <T>(url: string, init?: FetchInit) => ask((net) => net.jsonWithSource<T>(url, init))
    }
  }

  /**
   * Asks again, after a pause, when the connection fails or MusicBrainz answers an error while an
   * artist page gathers: the page already shows what came, so waiting beats throwing it all away.
   * A busy MusicBrainz is not asked again here: the client has already waited for it (BUSY_PATIENCE_MS),
   * and asking anew would start that wait over, up to 20 minutes in all.
   */
  async function patiently<T>(id: string, ask: () => Promise<T>): Promise<T> {
    for (let round = 0; ; round++) {
      try {
        return await ask()
      } catch (error) {
        const wait = GATHER_PATIENCE_MS[round]
        if (wait === undefined || !isAppError(error) || error.code !== 'NETWORK') throw error
        console.warn(`[music] artist ${id}: ${error.message}; asking again in ${wait / 1000} s`)
        await sleep(wait)
      }
    }
  }

  // ── artist assembly ──────────────────────────────────────────────────
  const loaded = new Map<string, { model: ArtistModel; at: number }>()
  const loading = new Map<string, Promise<ArtistModel>>()
  /** The newest snapshot of an artist still loading: its Albums tab opens once the album list is whole. */
  const partial = new Map<string, ArtistModel>()

  async function assemble(id: string): Promise<ArtistModel> {
    const ranks = { popular: { priority: ON_SCREEN_PRIORITY }, albums: { priority: 0 } }
    tabRanks.set(id, ranks)
    const began = now()
    const net = whileShown(id)
    // url-rels also feeds the artist picture, so both share one cached MusicBrainz answer.
    const { data: artist, cached: artistCached } = await net.jsonWithSource<MbArtist>(`${MB}/artist/${id}?fmt=json&inc=url-rels`)
    if (!artist) throw new AppError('NOT_FOUND', `No artist ${id}`)
    const gathered = emptyGathered(artist)
    const progress = (): void => {
      const model = buildModel(gathered)
      partial.set(id, model)
      deps.events.emit('music.artistProgress', { id, artist: artistView(model, history(), false) })
    }
    repaint.set(id, progress)
    // Everything already on disk arrives in a blink: only what took a request is worth a snapshot.
    let fresh = !artistCached
    if (fresh) progress()
    const playsAsked = new Set<string>()
    // Three things at once (each host keeps its own pace, and MusicBrainz takes the two lists in
    // turn): ListenBrainz's top songs for Popular, the album list (a few pages), and the releases with
    // their track lists for the Songs tab (up to hundreds of pages for the biggest artists).
    const top = topRecordings(net, id).then((rows) => {
      gathered.top = rows ?? []
      gathered.topKnown = rows !== null
      // Kept on disk the same day as the artist: no snapshot when that came from disk.
      if (rows?.length && fresh) progress()
      return rows
    })

    const albums = (async () => {
      for (let offset = 0; ; ) {
        const { data: page, cached } = await patiently(id, () => net.jsonWithSource<GroupPage>(groupPageUrl(id, offset), { priority: ranks.albums }))
        const got = page?.['release-groups'] ?? []
        addGroups(gathered, got)
        offset += got.length
        fresh ||= !cached
        if (got.length === 0 || offset >= (page?.['release-group-count'] ?? 0)) break
        if (!cached) progress()
      }
      // Play counts per release group (one ListenBrainz call) so the Albums tab can sort by "Most popular".
      for (const g of gathered.groups.keys()) playsAsked.add(g)
      gathered.groupListens = await popularity(net, 'release-group', [...playsAsked])
      gathered.albumsComplete = true
      if (fresh) progress()
      console.log(`[music] artist ${id}: ${gathered.groups.size} albums in ${now() - began} ms`)
    })()

    const songs = (async () => {
      // Without ListenBrainz's top list, ask the plays of each page's recordings instead, while
      // MusicBrainz sends the next page (another host, so it costs no extra wait).
      const known = (await top) !== null
      let plays: Promise<void> = Promise.resolve()
      // With track lists included MusicBrainz returns fewer than 100 releases per call, so the next
      // page starts after what actually came back, not at offset + 100.
      for (let offset = 0; ; ) {
        // Without the top list, Popular (the tab shown first) is made of these releases' songs: their
        // first page goes ahead of the album list, unless the Albums tab is the one on screen.
        const first = offset === 0 && !known ? { priority: ranks.popular } : undefined
        const { data: page, cached } = await patiently(id, () => net.jsonWithSource<ReleasePage>(releasePageUrl(id, offset), first))
        const got = page?.releases ?? []
        addReleases(gathered, got)
        if (!known) {
          plays = plays.then(() => recordingPlays(net, got)).then((rows) => void gathered.top.push(...rows))
          // Awaited below; this only keeps a failure from counting as unhandled meanwhile.
          plays.catch(() => undefined)
        }
        offset += got.length
        const more = got.length > 0 && offset < (page?.['release-count'] ?? 0)
        if (more && !cached) progress()
        if (!more) break
      }
      await plays
    })()

    try {
      await Promise.all([albums, songs])
    } finally {
      partial.delete(id)
    }
    // Release groups only the releases named (rare) get their plays too.
    const unplayed = [...gathered.groups.keys()].filter((g) => !playsAsked.has(g))
    if (unplayed.length) Object.assign(gathered.groupListens, await popularity(net, 'release-group', unplayed))
    console.log(`[music] artist ${id}: ${gathered.groups.size} albums, ${gathered.releases.length} releases in ${now() - began} ms`)
    return buildModel(gathered)
  }

  function artistModel(id: string): Promise<ArtistModel> {
    const kept = loaded.get(id)
    if (kept && now() - kept.at < CACHE_TTL_MS) return Promise.resolve(kept.model)
    const running = loading.get(id)
    if (running) return running
    const p = assemble(id)
      .then((model) => {
        loaded.delete(id)
        loaded.set(id, { model, at: now() })
        while (loaded.size > KEEP_ARTISTS) loaded.delete(loaded.keys().next().value!)
        return model
      })
      .finally(() => {
        loading.delete(id)
        repaint.delete(id)
        tabRanks.delete(id)
      })
    loading.set(id, p)
    return p
  }

  return {
    openPage() {
      page.abort()
      page = new AbortController()
      pageNumbers.set(page.signal, ++pageCount)
      if (TRACE) console.log(`[music] trace page ${pageCount} opened`)
      return page.signal
    },
    search: (query, signal) => search(asked(signal), history(), query, (result) => deps.events.emit('music.searchProgress', { query, result })),
    async artist(id, signal = page.signal) {
      show(id, signal)
      const model = artistModel(id)
      // Every visit opens on Popular.
      lookAt(id, 'popular')
      return artistView(await model, history(), true)
    },
    artistTab: lookAt,
    async browse({ artistId, tab, sort, hiddenKinds, offset }) {
      // The Albums and Songs tabs sit on the artist page, so that artist is on screen.
      if (shown?.id !== artistId) show(artistId, page.signal)
      // The Albums tab opens as soon as the album list is whole; the songs may still be coming.
      const early = partial.get(artistId)
      const model = tab === 'albums' && early?.albumsComplete && !loaded.has(artistId) ? early : await artistModel(artistId)
      return browseModel(model, history(), { tab, sort, hiddenKinds, offset })
    },
    song: (id, signal) => songDetails(asked(signal), history(), id, (song) => deps.events.emit('music.songProgress', { id, song })),
    album: (id, signal) => albumDetails(asked(signal), history(), id),
    recommended: (signal) => recommend(asked(signal), deps.db, history(), (partial) => deps.events.emit('music.recommendedProgress', partial)),
    similarArtists: (id) => similarArtists(forLike(), id),
    albumsLike: (artistId) => albumsLike(forLike(), history(), artistId, (partial) => deps.events.emit('music.albumsLikeProgress', partial)),
    tracklists: (artistId) => artistTracklists(asked(), artistId),
    matchImport: (line) => matchImport(withInit(http, { priority: IMPORT_PRIORITY, traceTag: 'import' }), history(), line),
    image: createImageSource({ http: pictures, fanartKey: () => deps.settings.secret('fanartKey') })
  }
}
