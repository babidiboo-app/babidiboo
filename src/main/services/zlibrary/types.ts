// What the rest of the app knows of Z-Library.
import type { BookLanguage, ZlibraryLogin, ZlibraryStatus } from '@shared/types'
import type { DownloadMethod } from '../downloads/types'

/** One copy as the site lists it, before matching and ranking. */
export interface ZlibraryCopy {
  id: string
  hash: string
  /** Site path a visitor downloads from; null when the site gave none. */
  dl: string | null
  title: string
  author: string | null
  series: string | null
  /** Stated by the site; null when empty (the number is then often in the title). */
  volume: number | null
  year: number | null
  publisher: string | null
  /** "2nd", "Collector's": the site's own words. */
  edition: string | null
  /** ISBNs and Amazon numbers it carries, in capitals without hyphens; other codes may sit among them. */
  identifiers: string[]
  pages: number | null
  /** `babi-img://`; null when the site has none. */
  coverUrl: string | null
  /** ISO 639-1 when it is one the app asks for; null otherwise. */
  language: BookLanguage | null
  /** Lowercase, without the dot. */
  extension: string
  sizeBytes: number | null
  md5: string | null
}

export interface ZlibraryService extends DownloadMethod {
  kind: 'zlibrary'
  /** Works without a login. Rejects with AppError NETWORK / SERVICE_BUSY when no address answered. */
  search(query: { text: string; language?: BookLanguage; extensions?: readonly string[] }, signal?: AbortSignal): Promise<ZlibraryCopy[]>
  status(): Promise<ZlibraryStatus>
  login(input: { email: string; password: string }): Promise<ZlibraryLogin>
  logout(): Promise<void>
}
