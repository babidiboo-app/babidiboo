// What the rest of the app knows of the book catalog and of book-name matching.
import type { BookDetails, BookEditions, BookKind, BookLanguage, BookSearch } from '@shared/types'

export interface BooksService {
  /** Books, comics and manga together, best match first. Rejects with AppError NETWORK / SERVICE_BUSY when every catalog failed. */
  search(query: string): Promise<BookSearch>
  details(bookId: string): Promise<BookDetails>
  /** Every edition the catalog knows of a book on its own. Asks for several pages one after the other: can take seconds. */
  editions(bookId: string): Promise<BookEditions>
  /** The book numbers (`bookNumber`) of each printing the catalog knows: copies carrying two of one list are the same edition. */
  printings(bookId: string): Promise<string[][]>
}

export interface BookPictures {
  /** Source "books" of the babi-img:// protocol. The covers asked for last, those on screen now, are fetched first. */
  image(path: string): Promise<Response | null>
  /**
   * The user opened another page (`name` tells pages apart). The covers the left one still waits for are
   * dropped: Open Library takes 2 to 4 s for each, one at a time, and the new page's would queue behind them.
   */
  openPage(name: string): void
  /** The page open now; aborted once it is left. */
  page(): AbortSignal
  /** Fetches the covers of a list in order, behind any cover on screen, unless the page they are for was left. */
  prepare(coverUrls: readonly (string | null)[], wantedBy: AbortSignal): void
}

/** The book a copy is looked for. */
export interface WantedBook {
  kind: BookKind
  /** Every name of the book, or of the series when `volume` is set or the whole series is wanted. */
  titles: string[]
  /** May be empty. */
  authors: string[]
  /** Of those, who only wrote the novel a manga is drawn from: a copy they sign alone may be that novel. */
  novelists?: string[]
  /** The volume wanted; null for a book on its own; 'all' for a whole series. */
  volume: number | null | 'all'
  /** The title the volume wanted has of its own, when the catalog knows it. */
  volumeTitle?: string | null
  /** The highest volume the catalog knows of the series. */
  lastVolume?: number
}

/** What a copy or a file says about itself. */
export interface BookName {
  /** Title as written: a release name, a file path inside a torrent, or a Z-Library title. */
  name: string
  /** Stated apart from the name (Z-Library): null when the library knows none, absent when only the name is known. */
  author?: string | null
  volume?: number | null
  format?: string | null
}

export interface ParsedBookName {
  /** First and last volume it holds; the same number twice for one volume; null when it names none. */
  volumes: { from: number; to: number } | null
  /** Lowercase extension or format word ("epub", "cbz"); null when it names none. */
  format: string | null
  /** The language the name states; null when it states none. */
  language: BookLanguage | null
}

export interface BookMatch {
  parsed: ParsedBookName
  /** Holds more than what was asked for (a pack, an omnibus): only the wanted files are taken from it. */
  pack: boolean
  /** The name leaves out whether every volume is there; the files inside tell. */
  maybeWhole: boolean
  /** A manga drawn in black and white, coloured since: comes after the plain ones. */
  coloured: boolean
  /** 0–1, how surely the copy is the book: exact title and author 1, a typo or a missing author lower. */
  sureness: number
}
