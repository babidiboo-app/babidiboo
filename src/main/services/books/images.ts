// babi-img://books/ol/<cover number> and babi-img://books/al/<file> → the covers of Open Library and
// AniList, kept on disk. A new cover gets a new number or file name at both, so a month is safe.
import { join } from 'node:path'
import { createCachedImageSource } from '../../app/protocol'
import type { ServiceDeps } from '../deps'
import type { BookPictures } from './types'

const MONTH_MS = 30 * 24 * 60 * 60 * 1000
const COVER_NUMBER = /^ol\/(\d{1,12})$/
const COVER_FILE = /^al\/([A-Za-z0-9_-]{1,64}\.(?:jpg|jpeg|png|webp))$/
const ANILIST_COVERS = 'https://s4.anilist.co/file/anilistcdn/media/manga/cover/large/'

/** Only cover numbers and file names the two catalogs really use reach the network; anything else is a 404. */
export function bookImageUrl(path: string): string | null {
  const number = COVER_NUMBER.exec(path)
  if (number) return `https://covers.openlibrary.org/b/id/${number[1]}-L.jpg`
  const file = COVER_FILE.exec(path)
  return file ? ANILIST_COVERS + file[1] : null
}

export const openLibraryCover = (coverId: number | null): string | null => (coverId === null ? null : `babi-img://books/ol/${coverId}`)

export function aniListCover(url: string | null | undefined): string | null {
  if (!url?.startsWith(ANILIST_COVERS)) return null
  const path = `al/${url.slice(ANILIST_COVERS.length)}`
  // AniList's "no picture" picture.
  return COVER_FILE.test(path) && !path.endsWith('/default.jpg') ? `babi-img://books/${path}` : null
}

export function createBookPictures(deps: Pick<ServiceDeps, 'http' | 'paths'>): BookPictures {
  let shown = ''
  let page = new AbortController()
  return {
    openPage(name) {
      // A page that refreshes itself keeps the covers it is waiting for.
      if (name === shown) return
      shown = name
      page.abort()
      page = new AbortController()
    },
    image: createCachedImageSource({
      http: deps.http,
      dir: join(deps.paths.userData, 'cache', 'images', 'books'),
      resolve: bookImageUrl,
      ttlMs: MONTH_MS,
      signal: () => page.signal
    })
  }
}
