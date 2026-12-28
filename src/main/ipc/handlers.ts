// Maps every contract method to a service call. The Handlers type makes a missing method a
// compile error. Slices edit only the lines of their own methods.
import { AppError } from '@shared/errors'
import { createMainTranslator } from '../app/i18n'
import { BUILDS_HOST, EXTERNAL_HOSTS, type Platform } from '../app/platform'
import { isInside } from '../app/paths'
import type { Services } from '../services'
import type { Handlers } from './registry'
import { readExport } from '../services/music-import'

export function createHandlers(s: Services, platform: Platform): Handlers {
  // The file manager may only be pointed inside the media folders (no `..` escapes).
  const insideFolders = (path: string) => {
    const { folders } = s.settings.get()
    if (![folders.movies, folders.tv, folders.music, folders.books].some((f) => isInside(f, path)))
      throw new AppError('FORBIDDEN', 'Only folders inside your media folders can be opened')
    return path
  }

  return {
    'app.info': () => platform.appInfo(),
    'app.openExternal': async ({ url }) => {
      const target = new URL(url)
      const host = target.hostname
      if (host === BUILDS_HOST) {
        if (platform.webRefused !== null) throw new AppError('FORBIDDEN', `Links to ${host} are refused (${platform.webRefused})`)
        return platform.openExternal(target.href)
      }
      if (!EXTERNAL_HOSTS[host]) throw new AppError('FORBIDDEN', `Links to ${host} are not allowed`)
      await platform.openExternal(url)
    },
    'app.openLogFolder': () => platform.openLogFolder(),
    'app.reportError': ({ where, message }) => console.warn(`[screen] ${where}: ${message}`),

    'settings.get': () => s.settings.get(),
    'settings.update': ({ patch }) => s.settings.update(patch),
    'settings.pickFolder': ({ kind }) => {
      const settings = s.settings.get()
      return platform.pickFolder(createMainTranslator(settings.language)(`pickFolder.${kind}`), settings.folders[kind])
    },
    'settings.setSecret': ({ name, value }) => s.settings.setSecret(name, value),
    'settings.secretsSet': () => s.settings.secretsSet(),
    'setup.state': () => ({ done: s.settings.setupDone() }),
    'setup.complete': ({ patch }) => s.settings.completeSetup(patch),

    'debrid.checkKey': ({ service, apiKey }) => s.debrid.checkKey(service, apiKey),

    'check.place': ({ area }) => s.cloudflare.place(area),
    'check.close': () => s.cloudflare.dismiss(),
    'signup.open': (req) => s.signup.open(req),
    'signup.show': ({ step }) => s.signup.show(step),
    'signup.place': ({ area }) => s.signup.place(area),
    'signup.close': () => s.signup.close(),
    'signup.openInBrowser': () => platform.openExternal(s.signup.browserAddress()),

    'indexers.recommended': () => s.indexers.recommended(),
    'indexers.catalog': () => s.indexers.catalog(),
    'indexers.accounts': () => s.indexers.accounts(),
    'indexers.saveAccount': (req) => s.indexers.saveAccount(req),
    'indexers.removeAccount': ({ id }) => s.indexers.removeAccount(id),

    'movies.search': ({ query }) => s.tmdb.searchMovies(query),
    'movies.details': ({ tmdbId }) => s.tmdb.movieDetails(tmdbId),
    'tv.search': ({ query }) => s.tmdb.searchShows(query),
    'tv.details': ({ tmdbId }) => s.tmdb.showDetails(tmdbId),
    'movies.poster': ({ tmdbId, language }) => s.tmdb.originalPoster('movie', tmdbId, language),
    'tv.poster': ({ tmdbId, language }) => s.tmdb.originalPoster('show', tmdbId, language),
    'people.credits': ({ personId }) => s.tmdb.personCredits(personId),
    'movies.genre': ({ genreId }) => s.tmdb.moviesByGenre(genreId),
    'tv.genre': ({ genreId }) => s.tmdb.showsByGenre(genreId),
    'movies.recommended': () => s.tmdb.recommendedMovies(),
    'tv.recommended': () => s.tmdb.recommendedShows(),
    'movies.like': ({ tmdbId }) => s.tmdb.moviesLike(tmdbId),
    'tv.like': ({ tmdbId }) => s.tmdb.showsLike(tmdbId),

    // Each music screen asks once for its page: a new page drops what the previous one still had
    // waiting or under way, and pauses an artist page that was still gathering until it is back.
    'music.search': ({ query }) => s.music.search(query, s.music.openPage()),
    'music.artist': ({ id }) => s.music.artist(id, s.music.openPage()),
    'music.artistTab': ({ id, tab }) => s.music.artistTab(id, tab),
    'music.browse': (req) => s.music.browse(req),
    'music.song': ({ id }) => s.music.song(id, s.music.openPage()),
    'music.album': ({ id }) => s.music.album(id, s.music.openPage()),
    'music.recommended': () => s.music.recommended(s.music.openPage()),
    // A page's "like this" section belongs to the page already open: it is no new page.
    'music.similarArtists': ({ id }) => s.music.similarArtists(id),
    'music.albumsLike': ({ artistId }) => s.music.albumsLike(artistId),

    'books.search': ({ query }) => {
      s.books.openPage(`search ${query}`)
      return s.books.search(query)
    },
    'books.editions': ({ bookId }) => s.books.editions(bookId),
    'books.details': ({ bookId }) => {
      s.books.openPage(bookId)
      return s.books.details(bookId)
    },

    'zlibrary.status': () => s.zlibrary.status(),
    'zlibrary.login': (input) => s.zlibrary.login(input),
    'zlibrary.logout': () => s.zlibrary.logout(),

    'searchHistory.list': ({ kind }) => s.searchHistory.list(kind),
    'searchHistory.add': ({ kind, query }) => s.searchHistory.add(kind, query),
    'searchHistory.remove': ({ kind, query }) => s.searchHistory.remove(kind, query),
    'searchHistory.clear': () => s.searchHistory.clear(),

    'import.read': ({ source, name, bytes }) => readExport(source, name, bytes),
    'import.link': ({ url }) => s.links.read(url),
    'lists.start': (input) => s.lists.start(input),
    'lists.all': () => s.lists.all(),
    'lists.get': ({ id }) => s.lists.get(id),
    'lists.tick': ({ id, keys, on }) => s.lists.tick(id, keys, on),
    'lists.download': ({ id }) => s.lists.download(id),
    'lists.choose': ({ id, key, match }) => s.lists.choose(id, key, match),
    'lists.answer': ({ id, key, ...answer }) => s.lists.answer(id, key, answer),
    'lists.retry': ({ id, key }) => s.lists.retry(id, key),
    'lists.retryAll': ({ id, failedOnly }) => s.lists.retryAll(id, failedOnly ?? false),
    'lists.later': ({ id, key }) => s.lists.later(id, key),
    'lists.remove': ({ id }) => s.lists.remove(id),

    'releases.list': ({ target, languages }) => s.grab.list(target, languages),
    'releases.join': ({ target, site }) => s.grab.join(target, site),
    'releases.rerank': ({ target, wants }) => s.grab.rerank(target, wants),
    'grab.auto': ({ target, choice, vpnAccepted, format, take, languages, anyway, version, edition }) => s.grab.auto(target, choice, vpnAccepted, format, take, languages, anyway, version, edition),
    'grab.decide': ({ target, choice, format, languages, anyway, version, edition }) => s.grab.decide(target, choice, format, languages, anyway, version, edition),
    'grab.editions': ({ target }) => s.grab.editions(target),
    'grab.languages': ({ target }) => s.grab.languages(target),
    'grab.pick': ({ target, releaseId, vpnAccepted }) => s.grab.pick(target, releaseId, vpnAccepted),
    'grab.albumAlternatives': ({ albumId }) => s.grab.albumAlternatives(albumId),

    'downloads.list': () => s.downloads.list(),
    'downloads.pause': ({ id }) => s.downloads.pause(id),
    'downloads.resume': ({ id }) => s.downloads.resume(id),
    'downloads.cancel': ({ id }) => s.downloads.cancel(id),
    'downloads.retry': ({ id }) => s.downloads.retry(id),
    'downloads.clear': ({ id }) => s.downloads.clear(id),
    'downloads.clearFinished': () => s.downloads.clearFinished(),
    // Shown selected in the file manager, never opened with the inode/directory default (that can be an editor).
    'downloads.openFolder': async ({ id }) => platform.revealPath(insideFolders(await s.downloads.revealPathOf(id))),
    'downloads.tracks': ({ id }) => s.downloads.tracks(id),
    'downloads.keepTracks': (request) => s.downloads.keepTracks(request),
    'downloads.keepAllTracks': (request) => s.downloads.keepAllTracks(request),
    'downloads.askTracks': ({ id, later }) => s.downloads.askTracks(id, later),
    'downloads.answerCopy': ({ id, answer }) => s.downloads.answerCopy(id, answer),
    'downloads.answerLogin': ({ answer }) => s.downloads.answerLogin(answer),
    'tracks.library': () => s.downloads.tracksLibrary(),
    'tracks.tidyLibrary': ({ itemIds }) => s.downloads.tidyLibrary(itemIds),

    'updates.status': () => s.updater.status(),
    'updates.prompt': () => s.updater.prompt(),
    'updates.check': () => s.updater.checkNow({ manual: true }),
    'updates.download': ({ fromPrompt }) => s.updater.download({ fromPrompt }),
    'updates.install': () => s.updater.install(),
    'updates.later': ({ version }) => s.updater.later(version),
    'updates.ignore': ({ version }) => s.updater.ignore(version)
  }
}
