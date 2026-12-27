// babi-img://books/ol/<cover number> (ol/m/<cover number> for the small one), babi-img://books/al/<file>
// (al/medium/<file> for a manga AniList has no large cover of) and babi-img://books/zl/<host>/<path> → the covers of
// Open Library, AniList and Z-Library, kept on disk. A new cover gets a new number or file name at all three, so a
// month is safe.
import { join } from 'node:path'
import { createCachedImageSource } from '../../app/protocol'
import type { HttpRequest, HttpResponse, PoliteClient } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import type { BookPictures } from './types'

const MONTH_MS = 30 * 24 * 60 * 60 * 1000
const COVER_NUMBER = /^ol\/(m\/)?(\d{1,12})$/
const COVER_FILE = /^al\/(medium\/)?([A-Za-z0-9_-]{1,64}\.(?:jpg|jpeg|png|webp))$/
const COVER_COPY = /^zl\/((?:[a-z0-9-]+\.)+cdn-zlib\.sk\/covers\d*\/(?:[\w-]+\/)*[\w-]+\.(?:jpg|jpeg|png|webp))$/
const ANILIST_COVERS = 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/'
const BABI = 'babi-img://books/'
/** Covers asked for this close together came on screen together. */
const TOGETHER_MS = 150

/** Only cover numbers and addresses the three sites really use reach the network; anything else is a 404. */
export function bookImageUrl(path: string): string | null {
  const number = COVER_NUMBER.exec(path)
  if (number) return `https://covers.openlibrary.org/b/id/${number[2]}-${number[1] ? 'M' : 'L'}.jpg`
  const file = COVER_FILE.exec(path)
  if (file) return `${ANILIST_COVERS}${file[1] ?? 'large/'}${file[2]}`
  const copy = COVER_COPY.exec(path)
  return copy ? `https://${copy[1]}` : null
}

/** The small cover, for lists. */
export const openLibraryCover = (coverId: number | null): string | null => (coverId === null ? null : `${BABI}ol/m/${coverId}`)

/** The same cover, large, for the book's own page. */
export const largeCover = (coverUrl: string | null): string | null => coverUrl?.replace(`${BABI}ol/m/`, `${BABI}ol/`) ?? null

export function aniListCover(url: string | null | undefined): string | null {
  if (!url?.startsWith(ANILIST_COVERS)) return null
  const path = `al/${url.slice(ANILIST_COVERS.length).replace(/^large\//, '')}`
  // AniList's "no picture" picture.
  return COVER_FILE.test(path) && !path.endsWith('/default.jpg') ? `${BABI}${path}` : null
}

/** null for the site's "no cover" picture, which has an address of another shape. */
export function zlibraryCover(url: string): string | null {
  const path = url.replace(/^https:\/\//, 'zl/')
  return COVER_COPY.test(path) ? `${BABI}${path}` : null
}

interface Waiting {
  request: HttpRequest
  answer: PromiseWithResolvers<HttpResponse>
}

/** One request at a time per site, the most wanted first (then the oldest), judged when the site is free again. */
function inOrder(http: PoliteClient, wantedness: (url: string) => number): PoliteClient {
  const lines = new Map<string, { waiting: Waiting[]; busy: boolean }>()

  async function serve(line: { waiting: Waiting[]; busy: boolean }): Promise<void> {
    line.busy = true
    while (line.waiting.length > 0) {
      let next = 0
      for (let i = 0; i < line.waiting.length; i++) {
        // A dropped one is answered (CANCELLED) without reaching the site: at once.
        if (line.waiting[i]!.request.signal?.aborted) {
          next = i
          break
        }
        if (wantedness(line.waiting[i]!.request.url) > wantedness(line.waiting[next]!.request.url)) next = i
      }
      const [{ request, answer }] = line.waiting.splice(next, 1) as [Waiting]
      await http.request(request).then(answer.resolve, answer.reject)
    }
    line.busy = false
  }

  return {
    ...http,
    request(request) {
      const { host } = new URL(request.url)
      let line = lines.get(host)
      if (!line) lines.set(host, (line = { waiting: [], busy: false }))
      const answer = Promise.withResolvers<HttpResponse>()
      line.waiting.push({ request, answer })
      if (!line.busy) void serve(line)
      return answer.promise
    }
  }
}

export function createBookPictures(deps: Pick<ServiceDeps, 'http' | 'paths'>): BookPictures {
  let shown = ''
  let page = new AbortController()
  /** Outside addresses of the covers on screen, with the burst they came in: the latest is what the person looks at now. */
  const onScreen = new Map<string, number>()
  let burst = { number: 0, at: -Infinity }

  const load = createCachedImageSource({
    http: inOrder(deps.http, (url) => onScreen.get(url) ?? 0),
    dir: join(deps.paths.userData, 'cache', 'images', 'books'),
    resolve: bookImageUrl,
    ttlMs: MONTH_MS,
    signal: () => page.signal
  })

  return {
    openPage(name) {
      // A page that refreshes itself keeps the covers it is waiting for.
      if (name === shown) return
      shown = name
      page.abort()
      page = new AbortController()
    },
    page: () => page.signal,
    async image(path) {
      const url = bookImageUrl(path)
      if (!url) return null
      const at = performance.now()
      if (at - burst.at > TOGETHER_MS) burst = { number: burst.number + 1, at }
      const mine = burst.number
      onScreen.set(url, mine)
      try {
        return await load(path)
      } finally {
        if (onScreen.get(url) === mine) onScreen.delete(url)
      }
    },
    prepare(coverUrls, wantedBy) {
      if (wantedBy.aborted) return
      // Whatever fails here is asked again when it comes on screen.
      for (const url of coverUrls) if (url) load(url.slice(BABI.length)).catch(() => {})
    }
  }
}
