// Builds every service once. Each slice edits only the line that builds its own service.
import { join } from 'node:path'
import { BUILDS_ONION_URLS, BUILDS_REDIRECT_HOSTS, BUILDS_WEB_URLS } from '@shared/builds'
import { createMainTranslator } from '../app/i18n'
import { dohServersForPrograms } from '../http/privateDns'
import { socksTransport } from '../http/socks'
import type { ServiceDeps } from './deps'
import { createAudioFinisher } from './audio/finish'
import { createDoorBook, kvDoorStore } from './builds/doors'
import { createBuildsSource } from './builds/source'
import { allowHostArgs, createTor, kvTorWayMemory, onionProbe } from './builds/tor'
import { createBooksService } from './books'
import { createCloudflareSolver, type BrowserDriver } from './cloudflare'
import { createDebridService } from './debrid'
import { createDownloadsService } from './downloads'
import { createGrabService } from './grab'
import { createSwarms, TRACKER_HOSTS } from './grab/swarms'
import { createIndexersService } from './indexers'
import { createMusicCatalog } from './music-catalog'
import { createMusicFetcher } from './music-fetch'
import { createMusicLinks } from './music-links'
import { createRecipeBook, kvRecipeStore } from './music-fetch/recipe'
import { createSearchHistory } from './search-history'
import { createSignupService, type SignupBrowser } from './signup'
import { createAllDebridPin } from './signup/alldebridPin'
import { createRealDebridDevice } from './signup/realdebridDevice'
import { createPlaylists, ffmpegDuration } from './playlists'
import { createMusicLists } from './music-lists'
import { createTmdbService } from './tmdb'
import { createTorrentEngine } from './torrent'
import { createUpdater } from './updater'
import { kvIgnoreStore } from './updater/choices'
import { createVpnGuard } from './vpn'
import { createElectronHost } from './updater/electron-host'
import { locateHelper, locateTransport } from './torrent/locate'
import { spawnHelper } from './torrent/process'
import { createZlibraryService } from './zlibrary'

export type Services = ReturnType<typeof createServices>

export function createServices(
  deps: ServiceDeps,
  options: { webRefused: string | null; buildsRefused?: string | null; signupBrowser: SignupBrowser; checkDriver: BrowserDriver }
) {
  // The builds folder's addresses: built in, plus the ones a signed door list taught us.
  const doors = createDoorBook({ builtinOnions: BUILDS_ONION_URLS, builtinWeb: BUILDS_WEB_URLS, store: kvDoorStore(deps.db) })
  // One Tor for the project's own files (updates, recommended sites), started only while needed;
  // through the built-in bridges on a network that blocks Tor. The bridge transport looks names up
  // with the app's DoH servers (BABIDIBOO_DOH), never the computer's resolver.
  // Each way keeps its own state folder: a directory copy fetched directly would let a bridge
  // start finish before Tor knows its bridges, and it could then reach nothing.
  // Besides onion names, Tor reaches only the builds web addresses known at this start and the file
  // hosts they send downloads on to, and the trackers asked for real sharer counts (through an exit relay).
  const tor = createTor({
    launch: (way) => {
      const allow = allowHostArgs(doors.webs(), [...BUILDS_REDIRECT_HOSTS, ...TRACKER_HOSTS])
      return spawnHelper(
        locateHelper(deps.paths.bin),
        way === 'direct'
          ? ['tor-proxy', '--state-dir', join(deps.paths.userData, 'tor'), ...allow]
          : ['tor-proxy', '--state-dir', join(deps.paths.userData, `tor-${way}`), '--bridges', way, '--transport', locateTransport(deps.paths.bin), ...allow],
        { BABIDIBOO_DOH: dohServersForPrograms() }
      )
    },
    memory: kvTorWayMemory(deps.db),
    // With no onion known, the probe proves Tor works by reaching a web address through an exit.
    probe: onionProbe(() => {
      const onions = doors.onions()
      return onions.length ? onions : doors.webs()
    })
  })
  // Web addresses through a Tor exit, then onions over Tor, then the web address directly unless refused.
  const builds = createBuildsSource({ http: deps.http, tor, webRefused: options.webRefused, refused: options.buildsRefused ?? null, doors })
  const tmdb = createTmdbService(deps)
  const cloudflare = createCloudflareSolver(deps, { driver: options.checkDriver })
  const indexers = createIndexersService(deps, cloudflare, { builds })
  const music = createMusicCatalog(deps)
  const torrent = createTorrentEngine(deps)
  const debrid = createDebridService(deps)
  const signup = createSignupService(deps.events, {
    browser: options.signupBrowser,
    links: { alldebrid: createAllDebridPin(deps.http, Date.now), realdebrid: createRealDebridDevice(deps.http, Date.now) },
    checkKey: debrid.checkKey,
    saveC411Key: (apikey) => indexers.saveAccount({ definitionId: 'c411', credentials: { apikey }, enabled: true })
  })
  // How YouTube Music's search is read: bundled, kept current from the builds folder without a release.
  const searchRecipe = createRecipeBook({ store: kvRecipeStore(deps.db), builds })
  const musicFetch = createMusicFetcher(deps, music, { recipes: searchRecipe })
  const links = createMusicLinks({
    http: deps.http,
    recipes: searchRecipe,
    pace: () => musicFetch.pace(),
    say: (problem) => createMainTranslator(deps.settings.get().language)(`music:linkProblem.${problem}`)
  })
  const audio = createAudioFinisher({ http: deps.http, binDir: deps.paths.bin })
  const zlibrary = createZlibraryService(deps, { tor })
  const books = createBooksService(deps, { zlibrary, tmdb })
  const vpn = createVpnGuard(deps)
  // A failed YouTube Music row asks grab for a torrent copy of the rest; grab is made after the queue, and only asked later.
  const downloads = createDownloadsService(deps, [torrent, debrid, musicFetch, zlibrary], {
    audio,
    musicFallback: (request) => grab.musicFallback(request),
    tracks: { sharing: torrent },
    vpnWarns: () => vpn.shouldWarn()
  })
  const grab = createGrabService(deps, { tmdb, indexers, music, musicFetch, downloads, vpn, books, zlibrary, swarms: createSwarms({ tor, transport: socksTransport }) })
  const searchHistory = createSearchHistory(deps.db)
  // A playlist from a link: its .m3u in the music folder, rewritten as its songs finish.
  const playlists = createPlaylists({
    db: deps.db,
    events: deps.events,
    musicFolder: () => deps.settings.get().folders.music,
    durationOf: ffmpegDuration(deps.paths.bin)
  })
  // Pasted links and imported files: matched, sent to Auto and followed by a job of their own.
  const lists = createMusicLists({ db: deps.db, events: deps.events, music, musicFetch, grab, downloads, playlists })
  const updater = createUpdater(
    { events: deps.events, builds, ignored: kvIgnoreStore(deps.db), downloadsRunning: () => downloads.running() },
    createElectronHost(deps.paths)
  )
  return { settings: deps.settings, doors, tmdb, cloudflare, indexers, music, torrent, debrid, signup, musicFetch, searchRecipe, links, books, zlibrary, downloads, grab, searchHistory, playlists, lists, updater }
}
