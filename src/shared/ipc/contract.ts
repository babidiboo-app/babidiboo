// THE renderer→main API. One entry per method: a zod schema for the request (validated in main
// before any handler runs) and a phantom response type. The renderer imports this file with
// `import type` only, so zod never reaches the renderer bundle.
//
// Adding a method: add it here, add its handler in src/main/ipc/handlers.ts (the Handlers type
// makes a missing handler a compile error), add a test. Never rename a method in place.
import { z } from 'zod'
import { AUDIO_LANGUAGES, AUDIO_PREFERENCES, CODEC_PROFILES, EXTRA_LANGUAGE_CHOICES, LANGUAGE_NEEDS, LANGUAGES, languageRequestProblem, UNSURE_CHOICES } from '../types/settings'
import { SEARCH_KINDS } from '../types/search'
import { FILM_VERSIONS } from '../types/releases'
import { SIGNUP_SITES, SIGNUP_STEPS } from '../types/signup'
import { BOOK_LANGUAGES, ZLIBRARY_LIMIT_ANSWERS } from '../types/books'
import type {
  AlbumsLike,
  AlbumAlternatives,
  AlbumView,
  AppInfo,
  AutoLanguages,
  ArtistRow,
  ArtistView,
  BookDetails,
  BookEditions,
  FoundEdition,
  BookSearch,
  BrowseView,
  CatalogEntry,
  DebridCheck,
  DownloadRow,
  GrabDecision,
  GrabOutcome,
  ImportFile,
  LinkContents,
  ListSummary,
  MusicList,
  IndexerAccount,
  KeepTracksResult,
  LibraryFile,
  LibraryProgress,
  MovieDetails,
  MovieHit,
  MusicRecommended,
  MusicSearch,
  PersonCredits,
  Recommended,
  RecommendedSites,
  ReleaseJoin,
  ReleaseList,
  SecretName,
  Settings,
  ShowDetails,
  ShowHit,
  SongView,
  TrackChoice,
  UpdatePrompt,
  UpdateStatus,
  ZlibraryLogin,
  ZlibraryStatus
} from '../types'

/** Pairs a request schema with its response type. */
function method<Res>() {
  return <Req extends z.ZodType>(req: Req) => ({ req, res: undefined as unknown as Res })
}

const empty = z.object({}).strict()
const tmdbId = z.number().int().positive()
const mbid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, 'not a MusicBrainz id')
const downloadId = z.object({ id: z.number().int().positive() }).strict()
const query = z.string().trim().min(1).max(200)
/** ISO 639-1 code, as TMDB gives `original_language`. */
const posterLanguage = z.string().regex(/^[a-z]{2,3}$/)
const resolution = z.enum(['480p', '720p', '1080p', '2160p'])
const songKind = z.enum(['Original', 'Live', 'Remix', 'Demo', 'Other version'])
const albumKind = z.enum(['Studio', 'Live', 'Remix', 'DJ-mix', 'Demo', 'Mixtape', 'Soundtrack', 'Compilation', 'Other'])
const browseSort = z.enum(['popular', 'newest', 'oldest', 'az'])
const folderPath = z.string().min(1).max(4096)
const signupStep = z.enum(SIGNUP_STEPS)
/** Where the site's page goes in the window, in the page's own pixels. */
const pageArea = z.object({ x: z.number(), y: z.number(), width: z.number().nonnegative(), height: z.number().nonnegative() }).strict()
const searchKind = z.enum(SEARCH_KINDS)
const bookId = z.string().regex(/^(ol:OL\d{1,12}W|al:\d{1,9})$/, 'not a book id')
const bookLanguage = z.enum(BOOK_LANGUAGES).optional()

const ytmSongTarget = z
  .object({
    kind: z.literal('ytmSong'),
    videoId: z.string().regex(/^[\w-]{6,20}$/),
    title: z.string().min(1).max(500),
    artist: z.string().min(1).max(500),
    album: z.string().min(1).max(500).nullable(),
    durationSeconds: z.number().int().min(0).max(86_400).nullable()
  })
  .strict()

export const grabTargetSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('movie'), tmdbId }).strict(),
  z.object({ kind: z.literal('show'), tmdbId }).strict(),
  z.object({ kind: z.literal('season'), tmdbId, season: z.number().int().min(1) }).strict(),
  z
    .object({ kind: z.literal('episode'), tmdbId, season: z.number().int().min(1), episode: z.number().int().min(1) })
    .strict(),
  z.object({ kind: z.literal('song'), recordingId: mbid, albumId: mbid }).strict(),
  z.object({ kind: z.literal('album'), albumId: mbid }).strict(),
  ytmSongTarget,
  z.object({ kind: z.literal('book'), bookId, language: bookLanguage, audio: z.literal(true).optional() }).strict(),
  z.object({ kind: z.literal('bookVolume'), bookId, volume: z.number().int().min(0).max(100_000), language: bookLanguage }).strict(),
  z.object({ kind: z.literal('bookSeries'), bookId, language: bookLanguage }).strict()
])

const itemKey = z.string().min(1).max(2000)
const listId = z.object({ id: z.number().int().positive() }).strict()
const importSource = z.enum(['spotify', 'deezer', 'amazon', 'csv'])
const name500 = z.string().max(500)
const importItems = z
  .array(
    z
      .object({
        key: itemKey,
        kind: z.enum(['album', 'song']),
        artist: name500,
        title: name500,
        album: name500.nullable(),
        group: z.enum(['albums', 'liked', 'playlist']),
        playlist: name500.nullable(),
        durationSeconds: z.number().int().positive().max(86400).optional()
      })
      .strict()
  )
  .min(1)
  .max(20_000)
const linkContentsSchema = z
  .object({
    source: z.enum(['spotify', 'deezer', 'youtubeMusic']),
    kind: z.enum(['song', 'album', 'playlist']),
    name: z.string().trim().min(1).max(500),
    items: importItems,
    unread: z.number().int().min(0).optional()
  })
  .strict()
const mark = z.enum(['downloaded', 'partly', 'none'])
/** A line found by the catalog or on YouTube Music (shared/types/import ImportMatch). */
const listFoundSchema = z.discriminatedUnion('status', [
  z
    .object({
      status: z.enum(['found', 'close']),
      target: grabTargetSchema,
      title: name500,
      artist: name500,
      album: name500.nullable(),
      albumId: z.string().max(100),
      artistId: z.string().max(100),
      coverUrl: z.string().max(2000).nullable(),
      mark
    })
    .strict(),
  z
    .object({
      status: z.literal('ytm'),
      target: ytmSongTarget,
      title: name500,
      artist: name500,
      album: name500.nullable(),
      mark
    })
    .strict()
])

/** Spoken languages: at least one, none twice. */
const spokenLanguages = z
  .array(z.object({ lang: z.enum(AUDIO_PREFERENCES), need: z.enum(LANGUAGE_NEEDS) }).strict())
  .min(1)
  .max(AUDIO_PREFERENCES.length)
  .refine((list) => new Set(list.map((a) => a.lang)).size === list.length, { message: 'a spoken language is listed twice' })

/** Subtitle languages, preferred first: possibly none, none twice. */
const subtitleLanguages = z
  .array(z.enum(AUDIO_LANGUAGES))
  .max(AUDIO_LANGUAGES.length)
  .refine((list) => new Set(list).size === list.length, { message: 'a subtitle language is listed twice' })

/** One download's languages (shared/types/settings LanguageRequest), whole. */
export const languageRequestSchema = z
  .object({ audio: spokenLanguages, playsFirst: z.enum(AUDIO_PREFERENCES), subtitles: subtitleLanguages })
  .strict()
  .refine((r) => languageRequestProblem(r) === null, { message: 'invalid language request' })

/** Deep-partial, strict: unknown keys are refused so a typo never silently does nothing. */
export const settingsPatchSchema = z
  .object({
    language: z.enum(LANGUAGES),
    originalTitles: z.boolean(),
    folders: z.object({ movies: folderPath, tv: folderPath, music: folderPath, books: folderPath }).partial().strict(),
    downloadMethod: z.enum(['debrid', 'torrent']),
    debrid: z.object({ service: z.enum(['realdebrid', 'alldebrid']) }).partial().strict(),
    sites: z.object({ useRecommended: z.boolean() }).partial().strict(),
    languages: z
      .object({
        audio: spokenLanguages,
        playsFirst: z.enum(AUDIO_PREFERENCES),
        subtitles: subtitleLanguages,
        askBeforeAuto: z.boolean(),
        extraLanguages: z.enum(EXTRA_LANGUAGE_CHOICES)
      })
      .partial()
      .strict()
      // A patch may change the played-first language alone; the settings service checks it against the saved list.
      .refine((l) => l.audio === undefined || l.playsFirst === undefined || l.audio.some((a) => a.lang === l.playsFirst), {
        message: 'the language played first must be one of the spoken languages'
      }),
    quality: z
      .object({
        unsure: z.enum(UNSURE_CHOICES),
        video: z
          .object({
            mode: z.enum(['default', 'custom']),
            codecProfile: z.enum(CODEC_PROFILES),
            allowLossless: z.boolean(),
            resolution: z.object({ movies: resolution, tv: resolution }).partial().strict()
          })
          .partial()
          .strict(),
        music: z
          .object({
            mode: z.enum(['default', 'custom']),
            allowLossless: z.boolean(),
            first: z.enum(['torrent', 'youtube']),
            rank: z.array(z.enum(['youtubeMusic', 'mp3_320', 'flac'])).min(1).max(3)
          })
          .partial()
          .strict()
      })
      .partial()
      .strict(),
    seeding: z
      .object({
        mode: z.enum(['default', 'forever', 'off']),
        hiddenCapLossyGB: z.number().min(0).max(10_000),
        hiddenCapLosslessGB: z.number().min(0).max(10_000)
      })
      .partial()
      .strict(),
    torrent: z.object({ vpnWarning: z.boolean() }).partial().strict(),
    books: z.object({ askZlibraryLogin: z.boolean() }).partial().strict(),
    startAtLogin: z.boolean(),
    showMessageBar: z.boolean(),
    tracksLibraryOffered: z.boolean(),
    artistView: z
      .object({
        sort: z.object({ albums: browseSort, songs: browseSort }).partial().strict(),
        hidden: z.object({ albums: z.array(albumKind), songs: z.array(songKind) }).partial().strict()
      })
      .partial()
      .strict()
  })
  .partial()
  .strict()

export const contract = {
  // ── app (skeleton, real) ────────────────────────────────────────────────
  'app.info': method<AppInfo>()(empty),
  /** Open a help link in the browser. Main refuses URLs outside its allowlist. */
  'app.openExternal': method<void>()(z.object({ url: z.url({ protocol: /^https$/ }) }).strict()),
  /** Open the folder with the log files, so a friend can send them. */
  'app.openLogFolder': method<void>()(empty),
  /** A screen showed an error (or crashed): main writes where and what to its log. */
  'app.reportError': method<void>()(z.object({ where: z.string().min(1).max(300), message: z.string().max(2000) }).strict()),

  // ── settings + setup (settings slice) ───────────────────────────────────
  'settings.get': method<Settings>()(empty),
  'settings.update': method<Settings>()(z.object({ patch: settingsPatchSchema }).strict()),
  /** Native folder picker; null when cancelled. Does not save: follow with settings.update. */
  'settings.pickFolder': method<string | null>()(z.object({ kind: z.enum(['movies', 'tv', 'music', 'books']) }).strict()),
  /** Write (or clear with null) a secret. Secrets are never read back by the renderer. */
  'settings.setSecret': method<void>()(
    z
      .object({
        name: z.enum(['debridKey', 'tmdbKey', 'fanartKey']),
        value: z.string().trim().min(1).max(512).nullable()
      })
      .strict()
  ),
  'settings.secretsSet': method<Record<SecretName, boolean>>()(empty),
  'setup.state': method<{ done: boolean }>()(empty),
  /** Save the wizard's answers and mark setup done (one transaction). */
  'setup.complete': method<Settings>()(z.object({ patch: settingsPatchSchema }).strict()),

  // ── debrid (debrid slice) ───────────────────────────────────────────────
  /** Checks a key against the service at once. On success also stores it as the debridKey secret. */
  'debrid.checkKey': method<DebridCheck>()(
    z.object({ service: z.enum(['realdebrid', 'alldebrid']), apiKey: z.string().trim().min(1).max(512) }).strict()
  ),

  // ── "I am human" check (indexers slice) ─────────────────────────────────
  /** Where the box for the check on screen has room for the site's page. The box opens and closes on cloudflare.check. */
  'check.place': method<void>()(z.object({ area: pageArea }).strict()),
  /** The user closed the box: the site is left out for a while. */
  'check.close': method<void>()(empty),

  // ── signup (signup slice) ───────────────────────────────────────────────
  /** Opens a site's real page over `area`. `fresh`: nobody is signed in on it any more. State comes in signup.changed. */
  'signup.open': method<void>()(z.object({ site: z.enum(SIGNUP_SITES), step: signupStep, area: pageArea, fresh: z.boolean() }).strict()),
  /** Goes to a step's page; on the step already open, its page again, or a new code when the last one is over. */
  'signup.show': method<void>()(z.object({ step: signupStep }).strict()),
  'signup.place': method<void>()(z.object({ area: pageArea }).strict()),
  'signup.close': method<void>()(empty),
  /** Opens the current step in the user's own browser; babidiboo keeps waiting for the answer. */
  'signup.openInBrowser': method<void>()(empty),

  // ── indexers (indexers slice) ───────────────────────────────────────────
  'indexers.recommended': method<RecommendedSites>()(empty),
  'indexers.catalog': method<CatalogEntry[]>()(empty),
  'indexers.accounts': method<IndexerAccount[]>()(empty),
  'indexers.saveAccount': method<IndexerAccount>()(
    z
      .object({
        definitionId: z.string().min(1).max(100),
        credentials: z.record(z.string().max(100), z.string().max(1024)),
        enabled: z.boolean().default(true)
      })
      .strict()
  ),
  'indexers.removeAccount': method<void>()(z.object({ id: z.number().int().positive() }).strict()),

  // ── movies + TV (tmdb slice) ────────────────────────────────────────────
  'movies.search': method<MovieHit[]>()(z.object({ query }).strict()),
  'movies.details': method<MovieDetails>()(z.object({ tmdbId }).strict()),
  'tv.search': method<ShowHit[]>()(z.object({ query }).strict()),
  'tv.details': method<ShowDetails>()(z.object({ tmdbId }).strict()),
  /**
   * The poster of a hit in its `posterLanguage` (babi-img:// address), or null to keep the one shown. Screens
   * ask after showing the hit, one at a time, so a search or a details page never waits for it.
   */
  'movies.poster': method<string | null>()(z.object({ tmdbId, language: posterLanguage }).strict()),
  'tv.poster': method<string | null>()(z.object({ tmdbId, language: posterLanguage }).strict()),
  /** A person's page: what they played in, directed, wrote or created. `personId` is TMDB's. */
  'people.credits': method<PersonCredits>()(z.object({ personId: tmdbId }).strict()),
  /** A genre's page: its most popular titles. Movie and TV genre ids differ, hence two methods. */
  'movies.genre': method<MovieHit[]>()(z.object({ genreId: tmdbId }).strict()),
  'tv.genre': method<ShowHit[]>()(z.object({ genreId: tmdbId }).strict()),
  /** What the tab shows before any search: like the latest downloads, else this week's trending titles. */
  'movies.recommended': method<Recommended<MovieHit>>()(empty),
  'tv.recommended': method<Recommended<ShowHit>>()(empty),
  /** A details page's "If you like this": TMDB's recommendations for that title. */
  'movies.like': method<MovieHit[]>()(z.object({ tmdbId }).strict()),
  'tv.like': method<ShowHit[]>()(z.object({ tmdbId }).strict()),

  // ── music (music-catalog slice; approach pending) ───────────────────────
  'music.search': method<MusicSearch>()(z.object({ query }).strict()),
  /** Resolves with the complete page; music.artistProgress events carry earlier snapshots. */
  'music.artist': method<ArtistView>()(z.object({ id: mbid }).strict()),
  /** The artist page switched tab: what that tab waits for goes first in MusicBrainz's line. */
  'music.artistTab': method<void>()(z.object({ id: mbid, tab: z.enum(['popular', 'albums', 'songs']) }).strict()),
  'music.browse': method<BrowseView>()(
    z
      .object({
        artistId: mbid,
        tab: z.enum(['albums', 'songs']),
        sort: browseSort,
        hiddenKinds: z.array(z.union([songKind, albumKind])),
        offset: z.number().int().min(0)
      })
      .strict()
  ),
  'music.song': method<SongView>()(z.object({ id: mbid }).strict()),
  'music.album': method<AlbumView>()(z.object({ id: mbid }).strict()),
  /** Resolves with the whole view; music.recommendedProgress carries earlier snapshots. */
  'music.recommended': method<MusicRecommended>()(empty),
  /** An artist page's "Similar artists". */
  'music.similarArtists': method<ArtistRow[]>()(z.object({ id: mbid }).strict()),
  /** An album page's "Albums from artists like this one"; music.albumsLikeProgress carries earlier snapshots. */
  'music.albumsLike': method<AlbumsLike>()(z.object({ artistId: mbid }).strict()),

  // ── books ───────────────────────────────────────────────────────────────
  /** Books, comics and manga together, best match first. */
  'books.search': method<BookSearch>()(z.object({ query }).strict()),
  'books.details': method<BookDetails>()(z.object({ bookId }).strict()),
  'books.editions': method<BookEditions>()(z.object({ bookId }).strict()),
  'zlibrary.status': method<ZlibraryStatus>()(empty),
  /** Logs in and keeps the session (never the password). */
  'zlibrary.login': method<ZlibraryLogin>()(
    z.object({ email: z.string().trim().min(3).max(320), password: z.string().min(1).max(512) }).strict()
  ),
  'zlibrary.logout': method<void>()(empty),

  // ── search history (search-history slice) ───────────────────────────────
  /** Past searches of one tab, newest first. Stays on this computer. */
  'searchHistory.list': method<string[]>()(z.object({ kind: searchKind }).strict()),
  /** Remember a search (moved to the top when already there). Answers the new list. */
  'searchHistory.add': method<string[]>()(z.object({ kind: searchKind, query }).strict()),
  /** Forget one search, any capitals. Answers the new list. */
  'searchHistory.remove': method<string[]>()(z.object({ kind: searchKind, query }).strict()),
  /** Forget every search on every tab. */
  'searchHistory.clear': method<void>()(empty),

  // ── import from another service (music-import slice) ────────────────────
  /**
   * Reads an export file the user dropped (Spotify's zip or one of its JSON files; Deezer's .xlsx; a CSV with Artist,
   * Title and optional Album columns). Fails INVALID_REQUEST, with a message for the screen, when the file holds no music lines.
   */
  'import.read': method<ImportFile>()(
    z
      .object({
        source: z.enum(['spotify', 'deezer', 'amazon', 'csv']),
        name: z.string().min(1).max(500),
        bytes: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= 200 * 1024 * 1024, { message: 'file empty or over 200 MB' })
      })
      .strict()
  ),
  /**
   * Reads what a Spotify, Deezer or YouTube Music link (song, album or playlist) points at. Fails INVALID_REQUEST,
   * with a message for the screen, when the link is not one of those; NOT_FOUND when the service has nothing there.
   */
  'import.link': method<LinkContents>()(z.object({ url: z.string().trim().min(1).max(2000) }).strict()),

  // ── music lists (music-lists slice) ─────────────────────────────────────
  // A link's contents or an imported file become a list that main matches, sends to Auto and follows by itself;
  // every change also comes as lists.lines (the changed lines) and lists.changed (the counts).
  /**
   * Makes a list of what a link read (`contents`) or of an imported file (`file`, named `name`) and starts matching
   * it. Older lists from the same place (links, or files) that never sent anything are removed (lists.removed).
   */
  'lists.start': method<MusicList>()(
    z.union([
      z.object({ contents: linkContentsSchema }).strict(),
      z.object({ file: z.object({ source: importSource, items: importItems }).strict(), name: z.string().trim().min(1).max(200) }).strict()
    ])
  ),
  /** Every list, newest first, as its counts. */
  'lists.all': method<ListSummary[]>()(empty),
  /** One list whole. Fails NOT_FOUND when it was removed. */
  'lists.get': method<MusicList>()(listId),
  /** Ticks or unticks lines (only a found line that is not downloaded yet is ticked). */
  'lists.tick': method<void>()(z.object({ id: listId.shape.id, keys: z.array(itemKey).max(20_000), on: z.boolean() }).strict()),
  /** Sends the ticked lines to Auto one at a time; a playlist's `<music folder>/Playlists/<name>.m3u` is written as its songs finish. */
  'lists.download': method<void>()(listId),
  /** "Search by hand": the line is this song or album from now on (ticked, nothing sent yet). */
  'lists.choose': method<void>()(z.object({ id: listId.shape.id, key: itemKey, match: listFoundSchema }).strict()),
  /** Answers Auto's question for a line (it goes to Auto again with the answer); `skip` drops it from the download. */
  'lists.answer': method<void>()(
    z
      .object({ id: listId.shape.id, key: itemKey, choice: z.enum(['again', 'missing', 'all']).optional(), vpnAccepted: z.boolean().optional(), format: z.enum(['confirmed', 'best']).optional(), skip: z.boolean().optional() })
      .strict()
  ),
  /** Asks the catalog again, sends the line to Auto again, or retries its failed downloads. */
  'lists.retry': method<void>()(z.object({ id: listId.shape.id, key: itemKey }).strict()),
  /** Retry on every line that failed; unless `failedOnly`, also on the lines nothing was found for. Lines waiting for an answer are left. */
  'lists.retryAll': method<void>()(z.object({ id: listId.shape.id, failedOnly: z.boolean().optional() }).strict()),
  /** "Try again later": Auto looks for a copy of the line again each day by itself. */
  'lists.later': method<void>()(z.object({ id: listId.shape.id, key: itemKey }).strict()),
  /** Forgets the list (its downloads stay in Downloads). */
  'lists.remove': method<void>()(listId),

  // ── grab (grab slice) ───────────────────────────────────────────────────
  /** Interactive: every copy found, ranked, best first. */
  'releases.list': method<ReleaseList>()(z.object({ target: grabTargetSchema, languages: languageRequestSchema.optional() }).strict()),
  /**
   * A site that was left out of that list while its check waited for a person has passed it:
   * search just that site for the same target and merge its copies into the list (re-ranked,
   * rows keep their ids). Fails NOT_FOUND when the list is gone (older than 30 minutes).
   */
  'releases.join': method<ReleaseJoin>()(z.object({ target: grabTargetSchema, site: z.string().min(1).max(200) }).strict()),
  /**
   * The Interactive filters changed: rank the copies that list already holds for these wants (null = Any), with no
   * new search; rows keep their ids. Saved settings are untouched. Fails NOT_FOUND when the list is gone.
   */
  'releases.rerank': method<ReleaseList>()(
    z
      .object({
        target: grabTargetSchema,
        wants: z.object({ resolution: resolution.nullable(), spoken: spokenLanguages.nullable() }).strict()
      })
      .strict()
  ),
  /**
   * Auto. Without `choice` it may answer needsChoice; call again with the user's answer. A needsConfirm is answered
   * with `format`; taking a copy offered by needsNearMiss, needsClosest or needsSubtitles with `take` (its id); going
   * on after unlikelyLanguages with `anyway: true`; a needsVersion with `version` (the one picked among those it listed).
   */
  'grab.auto': method<GrabOutcome>()(
    z
      .object({
        target: grabTargetSchema,
        choice: z.enum(['again', 'missing', 'all']).optional(),
        vpnAccepted: z.boolean().optional(),
        format: z.enum(['confirmed', 'best']).optional(),
        take: z.string().min(1).max(200).optional(),
        /** The languages this run is for (the pre-search question's answer); absent = the saved ones. */
        languages: languageRequestSchema.optional(),
        anyway: z.boolean().optional(),
        version: z.enum(FILM_VERSIONS).optional(),
        /** A book in one edition only (an id grab.editions gave); absent = the best copy of any. */
        edition: z.string().min(1).max(4000).optional()
      })
      .strict()
  ),
  /**
   * Auto's decision with nothing queued (SPEC "Quality for Auto › Auto's decision without a download"): `picked`
   * names the copies Auto would queue; any other answer is what grab.auto would say. Same fields as grab.auto but
   * `vpnAccepted` and `take`, which only matter to a download.
   */
  'grab.decide': method<GrabDecision>()(
    z
      .object({
        target: grabTargetSchema,
        choice: z.enum(['again', 'missing', 'all']).optional(),
        format: z.enum(['confirmed', 'best']).optional(),
        languages: languageRequestSchema.optional(),
        anyway: z.boolean().optional(),
        version: z.enum(FILM_VERSIONS).optional(),
        edition: z.string().min(1).max(4000).optional()
      })
      .strict()
  ),
  /** A book or a volume in the target's language: the editions Auto could take, for the window before it starts. */
  'grab.editions': method<FoundEdition[]>()(z.object({ target: grabTargetSchema }).strict()),
  /** Video: what the languages window before Auto starts from (saved languages; the show's last ones when they differ). */
  'grab.languages': method<AutoLanguages>()(z.object({ target: grabTargetSchema }).strict()),
  /** Interactive pick of one row from the last releases.list for that target. */
  'grab.pick': method<GrabOutcome>()(
    z.object({ target: grabTargetSchema, releaseId: z.string().min(1).max(200), vpnAccepted: z.boolean().optional() }).strict()
  ),
  /** Album: Auto found no whole copy; the artist's other albums with most of its songs that can be got (grab.albumAlternativesProgress). */
  'grab.albumAlternatives': method<AlbumAlternatives>()(z.object({ albumId: mbid }).strict()),

  // ── downloads (downloads slice) ─────────────────────────────────────────
  'downloads.list': method<DownloadRow[]>()(empty),
  'downloads.pause': method<void>()(downloadId),
  'downloads.resume': method<void>()(downloadId),
  'downloads.cancel': method<void>()(downloadId),
  'downloads.retry': method<void>()(downloadId),
  /** Remove a finished row from the list; the file stays. */
  'downloads.clear': method<void>()(downloadId),
  'downloads.clearFinished': method<void>()(empty),
  'downloads.openFolder': method<void>()(downloadId),
  /** The first file of a finished row that holds extra languages, with the default ticks; null when none is left. */
  'downloads.tracks': method<TrackChoice | null>()(downloadId),
  /**
   * Rewrites that file keeping only the video plus the listed audio and subtitle tracks (stream copy), and, with
   * `sameForOthers`, the row's other files that have the very same tracks. Resolves once done or refused.
   */
  'downloads.keepTracks': method<KeepTracksResult>()(
    z
      .object({
        id: z.number().int().positive(),
        itemId: z.number().int().positive(),
        keep: z.array(z.number().int().min(0).max(999)).min(1).max(200),
        sameForOthers: z.boolean()
      })
      .strict()
  ),
  /** "Keep the file as it is": that file, and with `sameForOthers` the row's others with the very same tracks, are left alone. */
  'downloads.keepAllTracks': method<void>()(
    z.object({ id: z.number().int().positive(), itemId: z.number().int().positive(), sameForOthers: z.boolean() }).strict()
  ),
  /**
   * A row waiting for its language choice. `later`: "Ask me later", the window closes and opens again by itself in
   * 30 minutes (and at each start) until answered. Not `later`: "Choose languages", it opens now.
   */
  'downloads.askTracks': method<void>()(z.object({ id: z.number().int().positive(), later: z.boolean() }).strict()),
  'downloads.answerCopy': method<void>()(z.object({ id: z.number().int().positive(), answer: z.enum(['switch', 'keep']) }).strict()),
  /**
   * The answer to a row paused on Z-Library's daily limit (DownloadRow.loginAsked), given to every such row:
   * `loggedIn` (after zlibrary.login) fetches the same copies again; `notNow` and `never` move on to the next copies,
   * and `never` stops the question for good.
   */
  'downloads.answerLogin': method<void>()(z.object({ answer: z.enum(ZLIBRARY_LIMIT_ANSWERS) }).strict()),
  /** Films and episodes downloaded before, not looked at yet, that would lose languages or get clear track names (one-time library window). */
  'tracks.library': method<LibraryFile[]>()(empty),
  /** Tidies those files with the default ticks, one after another (progress: tracks.libraryProgress); the others are left as they are. */
  'tracks.tidyLibrary': method<LibraryProgress>()(z.object({ itemIds: z.array(z.number().int().positive()).max(100000) }).strict()),

  // ── updates (updater slice) ─────────────────────────────────────────────
  'updates.status': method<UpdateStatus>()(empty),
  /** The update window waiting for an answer (asked once the window has loaded), or null. */
  'updates.prompt': method<UpdatePrompt | null>()(empty),
  /** Settings › "Check for updates": one check now, no window; resolves when it is over. Progress comes as updates.status. */
  'updates.check': method<void>()(empty),
  /** "Download update" (window 1, or Settings for a waiting version). fromPrompt: window 2 opens when it is done. */
  'updates.download': method<void>()(z.object({ fromPrompt: z.boolean() }).strict()),
  /** "Install now" / "Restart to update" (deb/rpm/pacman: the computer asks for its password first). */
  'updates.install': method<void>()(empty),
  /** "Remind me later" in an update window: ask again at the next launch or after 2 hours. */
  'updates.later': method<void>()(z.object({ version: z.string().min(1).max(64) }).strict()),
  /** "Ignore this update": never a window about this version again. */
  'updates.ignore': method<void>()(z.object({ version: z.string().min(1).max(64) }).strict())
} as const

export type Contract = typeof contract
export type Method = keyof Contract
/** What the renderer sends (before defaults are applied). */
export type Req<M extends Method> = z.input<Contract[M]['req']>
/** What the handler receives (after validation and defaults). */
export type ParsedReq<M extends Method> = z.output<Contract[M]['req']>
export type Res<M extends Method> = Contract[M]['res']

export const METHODS = Object.keys(contract) as Method[]
