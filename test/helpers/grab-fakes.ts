// Fakes for the services grab talks to, plus a small harness. Rank and parse are simplified but
// deterministic: rank keeps relevant rows ordered by seeders and picks the first with 5+ seeders.
import type {
  AlbumTrackRow,
  AlbumView,
  BookDetails,
  Episode,
  Genre,
  NearMiss,
  ReleaseRow,
  Season,
  Settings,
  SongView
} from '../../src/shared/types'
import { defaultSettings } from '../../src/shared/types'
import { createTestDb } from './db'
import { createEventBus, type EventBus } from '../../src/main/app/events'
import type { Db } from '../../src/main/db/database'
import type { ServiceDeps } from '../../src/main/services/deps'
import type { DownloadsService } from '../../src/main/services/downloads'
import type { EnqueueRequest } from '../../src/main/services/downloads/types'
import type { IndexerQuery, RawRelease, SearchOptions } from '../../src/main/services/indexers'
import type { ParsedTitle, RankInput, RankResult } from '../../src/main/services/releases'
import type { ReleaseTracklist } from '../../src/main/services/music-catalog'
import type { ZlibraryCopy, ZlibraryService } from '../../src/main/services/zlibrary/types'
import { createGrabService, type GrabService } from '../../src/main/services/grab'

export function raw(title: string, seeders: number | null = 50, extra: Partial<RawRelease> = {}): RawRelease {
  return {
    title,
    site: 'FakeSite',
    definitionId: 'fake',
    private: false,
    sizeBytes: 2_000_000_000,
    seeders,
    leechers: 1,
    magnet: `magnet:?xt=urn:btih:${title.replace(/\W+/g, '').toLowerCase().padEnd(40, '0').slice(0, 40)}`,
    torrentUrl: null,
    infohash: null,
    publishedAt: null,
    ...extra
  }
}

/** "The.Bear.2022.S03E04.1080p" → fields. Enough for the shapes grab cares about. */
export function fakeParse(name: string): ParsedTitle {
  const spaced = name.replace(/[._]+/g, ' ')
  const m = /^(.+?) (?:((?:19|20)\d{2})\b|S(\d{2})E(\d{2})|S(\d{2})\b|Complete\b|S(\d{2})-S(\d{2})\b)/i.exec(spaced)
  if (!m) return { title: spaced }
  const out: ParsedTitle = { title: m[1] ?? spaced }
  const year = /\b((?:19|20)\d{2})\b/.exec(spaced)
  if (year) out.year = Number(year[1])
  const ep = /S(\d{2})E(\d{2})/i.exec(spaced)
  const sn = /\bS(\d{2})\b/i.exec(spaced)
  const range = /S(\d{2})-S(\d{2})/i.exec(spaced)
  if (ep) {
    out.seasons = [Number(ep[1])]
    out.episodes = [Number(ep[2])]
  } else if (range) {
    const [from, to] = [Number(range[1]), Number(range[2])]
    out.seasons = Array.from({ length: to - from + 1 }, (_, i) => from + i)
  } else if (sn) out.seasons = [Number(sn[1])]
  if (/\bComplete\b/i.test(spaced)) out.complete = true
  return out
}

export function rowOf(r: RawRelease, id: string): ReleaseRow {
  return {
    id,
    media: 'video',
    source: 'torrent',
    qualityLabel: '1080p',
    codec: null,
    guessedCodec: null,
    qualityPips: 3,
    smallerFile: false,
    becomesMp3: false,
    sizeBytes: r.sizeBytes,
    languages: ['en'],
    languageGuess: null,
    resolution: '1080p',
    missingMust: [],
    trust: (r.seeders ?? 0) >= 5 ? 'popular' : 'risky',
    trustPips: 2,
    best: false,
    downloaded: false,
    version: null,
    rawName: r.title,
    site: r.site
  }
}

export interface Harness {
  grab: GrabService
  db: Db
  settings: Settings
  enqueued: EnqueueRequest[]
  searches: IndexerQuery[]
  /** The options each indexers.search call got, in step with `searches`. */
  searchOptions: (SearchOptions | undefined)[]
  /** The questions put to the backup sites (`backups: true`): kept apart from `searches`. */
  backupSearches: IndexerQuery[]
  rankInputs: RankInput[]
  queued: Set<string>
  downloadedNames: Set<string>
  /** Titles the fake rank marks as a guessed format: Auto asks before taking them. */
  askFirst: Set<string>
  /** Titles the fake rank offers as a near miss when nothing passes, with what they miss on. */
  nearMiss: Map<string, NearMiss>
  /** Titles the fake rank marks as lacking these must-have spoken languages: Auto never takes them, and may offer them as closest copies. */
  missingMust: Map<string, string[]>
  /** The languages ("fr-FR") of the sites switched on: one account per language. Empty: unknown, so no 'rare' warning. */
  siteLanguages: string[]
  clock: { now: number }
  /** What main would tell the windows: grab.progress, and the cloudflare.check events Auto listens to. */
  events: EventBus
  /** Names of the sites the fake indexers.search says it asked (onSites, then onSiteOver per site: 'check' for those that got onWaiting, 'empty' for those none of the copies found came from). Empty: it reports nothing. */
  sites: string[]
  /** What indexers.search answers, by query (and by the options it was given: `site`, `onWaiting`). */
  results: (q: IndexerQuery, options?: SearchOptions) => RawRelease[]
  /** What the backup sites answer. Default: nothing. */
  backupResults: (q: IndexerQuery) => RawRelease[]
  tmdb: {
    movies: Map<number, { title: string; year: string; runtimeMin: number | null; originalLanguage?: string | null; genres?: Genre[]; posterUrl?: string | null; releaseDate: string | null; notOut: boolean }>
    shows: Map<number, { title: string; year: string; runtimeMin: number | null; originalLanguage?: string | null; genres?: Genre[]; posterUrl?: string | null; seasons: Season[] }>
    ids: Map<string, { imdbId: string | null; tvdbId: number | null; originalTitle: string | null; englishTitle?: string | null; otherTitles?: string[]; releaseYears?: number[] }>
    /** namesakeYears, by movie id: release years of other films of the same title. */
    namesakes: Map<number, number[]>
  }
  music: {
    songs: Map<string, SongView>
    albums: Map<string, AlbumView>
    /** The official releases with tracklists, by artist id; a missing artist means MusicBrainz could not be asked. */
    tracklists: Map<string, ReleaseTracklist[]>
  }
  books: Map<string, BookDetails>
  /** Book numbers the catalog knows as one printing. */
  printings: string[][]
  /** What Z-Library answers, by query (a throw = out of reach), and what it was asked. */
  zlibrary: { results: (query: Parameters<ZlibraryService['search']>[0]) => ZlibraryCopy[]; asked: string[] }
  /** What the VPN guard answers to shouldWarn(), and how often it was asked. */
  vpn: { warn: boolean; asked: number }
  /** videoId by song title; a title missing from the map means "no match". */
  yt: { videos: Map<string, { videoId: string; durationSeconds: number }>; throws: boolean; asked: string[] }
}

export function episodes(season: number, count: number, aired = count): Episode[] {
  return Array.from({ length: count }, (_, i) => ({
    season,
    number: i + 1,
    title: `Episode ${i + 1}`,
    airDate: i < aired ? '2024-01-01' : '2099-01-01',
    aired: i < aired,
    runtimeMin: null,
    stillUrl: null,
    mark: 'none' as const
  }))
}

export function season(number: number, count: number, aired = count): Season {
  const eps = episodes(number, count, aired)
  return {
    number,
    name: `Season ${number}`,
    year: '2024',
    posterUrl: null,
    episodeCount: count,
    airedCount: aired,
    mark: 'none',
    episodes: eps
  }
}

export function track(n: number, title: string, recordingId = `rec-${n}`): AlbumTrackRow {
  return { disc: 1, number: String(n), position: n, title, lengthMs: 180_000 + n * 1000, recordingId, listens: 0, mark: 'none' }
}

export function albumView(id: string, title: string, tracks: AlbumTrackRow[], artist = 'Linkin Park'): AlbumView {
  return {
    id,
    title,
    artist,
    artistId: 'artist-1',
    type: 'Album',
    kind: 'Studio',
    year: '2003',
    listens: 0,
    coverUrl: null,
    mark: 'none',
    tracks
  }
}

export function songView(id: string, title: string, lengthMs: number | null = 187_000, artist = 'Linkin Park'): SongView {
  return {
    id,
    title,
    kind: 'Original',
    artist,
    artistId: 'artist-1',
    lengthMs,
    firstReleased: '2003',
    listens: 0,
    coverUrl: null,
    mark: 'none',
    albums: []
  }
}

/** `real`: use releases' own parseTitle and rank instead of the simple fakes. */
export function makeHarness(options: { real?: boolean } = {}): Harness {
  const db = createTestDb()
  const settings = defaultSettings({ movies: '/m', tv: '/t', music: '/u', books: '/b' })
  const clock = { now: 1_000_000 }
  const h = {
    db,
    settings,
    enqueued: [] as EnqueueRequest[],
    searches: [] as IndexerQuery[],
    searchOptions: [] as (SearchOptions | undefined)[],
    backupSearches: [] as IndexerQuery[],
    backupResults: (() => []) as Harness['backupResults'],
    sites: [] as string[],
    rankInputs: [] as RankInput[],
    queued: new Set<string>(),
    downloadedNames: new Set<string>(),
    askFirst: new Set<string>(),
    nearMiss: new Map<string, NearMiss>(),
    missingMust: new Map<string, string[]>(),
    siteLanguages: [] as string[],
    clock,
    events: createEventBus(),
    results: (_q: IndexerQuery): RawRelease[] => [],
    tmdb: { movies: new Map(), shows: new Map(), ids: new Map(), namesakes: new Map() },
    music: { songs: new Map(), albums: new Map(), tracklists: new Map() },
    yt: { videos: new Map(), throws: false, asked: [] as string[] },
    books: new Map(),
    printings: [],
    zlibrary: { results: () => [], asked: [] as string[] },
    vpn: { warn: false, asked: 0 }
  } as unknown as Harness

  const downloads: DownloadsService = {
    list: () => [],
    running: () => false,
    enqueue: (r) => {
      h.enqueued.push(r)
      return h.enqueued.length
    },
    isQueued: (t) => h.queued.has(JSON.stringify(t)),
    pause: () => {},
    resume: () => {},
    answerCopy: () => {},
    answerLogin: () => {},
    cancel: async () => {},
    retry: () => {},
    clear: () => {},
    clearFinished: () => {},
    revealPathOf: async () => '',
    downloadedNames: () => h.downloadedNames,
    tracks: async () => null,
    keepTracks: async () => ({ ok: true }),
    keepAllTracks: async () => {},
    askTracks: () => {},
    tracksLibrary: async () => [],
    tidyLibrary: async () => ({ done: 0, total: 0, failed: 0 }),
    start: () => {}
  }

  const rank = (input: RankInput): RankResult => {
    h.rankInputs.push(input)
    const sorted = [...input.releases].sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0))
    // Like the real rank: copies with 5 or more sharers pass the limits, and more sharers score higher.
    const rows = sorted.map((release, i) => ({
      release,
      parsed: fakeParse(release.title),
      row: {
        ...rowOf(release, `r${i}`),
        guessedCodec: h.askFirst.has(release.title) ? ({ codec: 'hevc', confidence: 'high' } as const) : null,
        missingMust: h.missingMust.get(release.title) ?? []
      },
      score: (release.seeders ?? 0) / 100,
      askFirst: h.askFirst.has(release.title),
      ok: (release.seeders ?? 0) >= 5 && !h.missingMust.has(release.title),
      missing: (release.seeders ?? 0) >= 5 ? (h.missingMust.get(release.title) ?? []) : [],
      episodeBytes: null
    }))
    // The best copy Auto may take (a guessed one included), and the best it may take without asking.
    const best = rows.find((r) => r.ok) ?? null
    const safe = rows.find((r) => r.ok && !r.askFirst) ?? null
    const close = best ? undefined : rows.find((r) => h.nearMiss.has(r.release.title))
    const nearMiss = close ? { row: close, nearMiss: h.nearMiss.get(close.release.title)! } : null
    return { rows, best, safe, wrongLanguages: [], nearMiss }
  }

  const deps = { db, events: h.events, settings: { get: () => h.settings } } as unknown as ServiceDeps

  h.grab = createGrabService(
    deps,
    {
      tmdb: {
        searchMovies: async () => [],
        searchShows: async () => [],
        personCredits: async () => ({ movies: [], shows: [] }),
        moviesByGenre: async () => [],
        recommendedMovies: async () => ({ basis: 'popular', items: [] }),
        recommendedShows: async () => ({ basis: 'popular', items: [] }),
        moviesLike: async () => [],
        showsLike: async () => [],
        showsByGenre: async () => [],
        originalPoster: async () => null,
        movieDetails: async (id: number) => {
          const m = h.tmdb.movies.get(id)
          if (!m) throw new Error(`no movie ${id}`)
          return {
            tmdbId: id,
            title: m.title,
            year: m.year,
            posterUrl: m.posterUrl ?? null,
            posterLanguage: null,
            rating: null,
            tagline: '',
            genres: m.genres ?? [],
            releaseDate: m.releaseDate,
            notOut: m.notOut,
            mark: 'none',
            overview: '',
            runtimeMin: m.runtimeMin,
            originalLanguage: m.originalLanguage ?? null,
            director: [],
            cast: [],
            collection: null
          }
        },
        showDetails: async (id: number) => {
          const s = h.tmdb.shows.get(id)
          if (!s) throw new Error(`no show ${id}`)
          return {
            tmdbId: id,
            title: s.title,
            year: s.year,
            posterUrl: s.posterUrl ?? null,
            posterLanguage: null,
            rating: null,
            status: 'Returning Series',
            network: '',
            seasonCount: s.seasons.length,
            episodeCount: 0,
            mark: 'none',
            overview: '',
            runtimeMin: s.runtimeMin,
            originalLanguage: s.originalLanguage ?? null,
            genres: s.genres ?? [],
            createdBy: [],
            cast: [],
            seasons: s.seasons
          }
        },
        externalIds: async (kind: 'movie' | 'show', id: number) => {
          const { imdbId, tvdbId, originalTitle, englishTitle, otherTitles, releaseYears } = h.tmdb.ids.get(`${kind}:${id}`) ?? { imdbId: null, tvdbId: null, originalTitle: null, englishTitle: null }
          return { imdbId, tvdbId, titles: [originalTitle, englishTitle].filter((t): t is string => !!t), otherTitles: otherTitles ?? [], releaseYears: releaseYears ?? [] }
        },
        namesakeYears: async (id: number) => h.tmdb.namesakes.get(id) ?? [],
        asianSeries: async () => []
      },
      indexers: {
        recommended: async () => ({ sites: [], languages: [] }),
        catalog: async () => h.siteLanguages.map((language) => ({ id: `site-${language}`, name: `Site ${language}`, description: '', language, privacy: 'public', media: ['movie', 'tv'], fields: [] })),
        accounts: () => h.siteLanguages.map((language, i) => ({ id: i + 1, definitionId: `site-${language}`, name: `Site ${language}`, enabled: true, private: false })),
        saveAccount: async () => {
          throw new Error('unused')
        },
        removeAccount: () => {},
        search: async (q, options) => {
          if (options?.backups) {
            h.backupSearches.push(q)
            return h.backupResults(q)
          }
          h.searches.push(q)
          h.searchOptions.push(options)
          const asked = h.sites.filter((name) => options?.site === undefined || name === options.site)
          if (asked.length > 0) options?.onSites?.(asked)
          const left = new Set<string>()
          const found = h.results(q, {
            ...options,
            onWaiting: (name) => {
              left.add(name)
              options?.onWaiting?.(name)
            }
          })
          for (const name of asked) options?.onSiteOver?.(name, left.has(name) ? 'check' : found.some((r) => r.site === name) ? 'answered' : 'empty')
          return found
        }
      },
      music: {
        openPage: () => new AbortController().signal,
        recommended: async () => {
          throw new Error('unused')
        },
        similarArtists: async () => {
          throw new Error('unused')
        },
        albumsLike: async () => {
          throw new Error('unused')
        },
        search: async () => {
          throw new Error('unused')
        },
        artist: async () => {
          throw new Error('unused')
        },
        artistTab: () => {
          throw new Error('unused')
        },
        browse: async () => {
          throw new Error('unused')
        },
        song: async (id) => {
          const s = h.music.songs.get(id)
          if (!s) throw new Error(`no song ${id}`)
          return s
        },
        album: async (id) => {
          const a = h.music.albums.get(id)
          if (!a) throw new Error(`no album ${id}`)
          return a
        },
        tracklists: async (artistId) => {
          const t = h.music.tracklists.get(artistId)
          if (!t) throw new Error(`no tracklists for ${artistId}`)
          return t
        }
      },
      books: {
        search: async () => {
          throw new Error('unused')
        },
        details: async (id) => {
          const book = h.books.get(id)
          if (!book) throw new Error(`no book ${id}`)
          return book
        },
        editions: async () => {
          throw new Error('unused')
        },
        printings: async () => h.printings
      },
      zlibrary: {
        kind: 'zlibrary',
        search: async (query) => {
          h.zlibrary.asked.push(query.text)
          return h.zlibrary.results(query)
        },
        status: async () => {
          throw new Error('unused')
        },
        login: async () => {
          throw new Error('unused')
        },
        logout: async () => {},
        fetch: async () => [],
        discard: async () => {}
      },
      musicFetch: {
        kind: 'ytmusic',
        pace: async () => {},
        match: async (input) => {
          h.yt.asked.push(input.title)
          if (h.yt.throws) throw new Error('rate limited')
          const v = h.yt.videos.get(input.title)
          return v ? { videoId: v.videoId, title: `${input.title} (audio)`, durationSeconds: v.durationSeconds } : null
        },
        byName: async () => null,
        keepToolsFresh: () => {},
        fetch: async () => [],
        discard: async () => {}
      },
      downloads,
      vpn: {
        shouldWarn: async () => {
          h.vpn.asked++
          return h.vpn.warn
        }
      }
    },
    { now: () => clock.now, ...(options.real ? {} : { rank, parseTitle: fakeParse }), newId: (() => { let n = 0; return () => `id${++n}` })() }
  )
  return h
}

export function addHistory(
  db: Db,
  row:
    | { kind: 'movie'; tmdbId: number; release?: string }
    | { kind: 'episode'; tmdbId: number; season: number; episode: number }
    | { kind: 'song'; recordingId: string; albumId: string }
    | { kind: 'book'; bookId: string; volume: number | null; audio?: boolean }
): void {
  if (row.kind === 'book') {
    db.prepare("INSERT INTO history (item_kind, book_id, volume, audio, title, method, dest_path, downloaded_at) VALUES ('book', ?, ?, ?, 't', 'zlibrary', '/x', '2026-01-01T00:00:00Z')").run(
      row.bookId,
      row.volume,
      row.audio ? 1 : 0
    )
    return
  }
  const base = "INSERT INTO history (item_kind, tmdb_id, season, episode, recording_id, album_id, title, method, dest_path, downloaded_at, release_name) VALUES (?,?,?,?,?,?,?,?,?,?,?)"
  const s = db.prepare(base)
  const at = '2026-01-01T00:00:00Z'
  if (row.kind === 'movie') s.run('movie', row.tmdbId, null, null, null, null, 't', 'torrent', '/x', at, row.release ?? null)
  else if (row.kind === 'episode') s.run('episode', row.tmdbId, row.season, row.episode, null, null, 't', 'torrent', '/x', at, null)
  else s.run('song', null, null, null, row.recordingId, row.albumId, 't', 'ytmusic', '/x', at, null)
}
