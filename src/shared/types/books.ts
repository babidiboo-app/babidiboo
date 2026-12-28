// The Books tab: books, comics and manga in one place. Facts come from Open Library (books, comics) and
// AniList (manga); copies come from Z-Library and the torrent sites (src/main/services/books, zlibrary).
import type { Mark } from './media'
import { AUDIO_LANGUAGES, type AudioLanguage } from './settings'

export const BOOK_KINDS = ['book', 'comic', 'manga'] as const
export type BookKind = (typeof BOOK_KINDS)[number]

/** The languages a book can be asked for in (ISO 639-1): the app asks before every download. */
export const BOOK_LANGUAGES = AUDIO_LANGUAGES
export type BookLanguage = AudioLanguage

/** A book's names by the language its catalog states for each, the usual one first. */
export type TitlesIn = Partial<Record<BookLanguage, string[]>>

/**
 * File formats Auto may take, best first (SPEC › Books): text books are read as EPUB, comics and manga as
 * CBZ/CBR; PDF only when there is nothing better.
 */
export const BOOK_FORMATS: Readonly<Record<BookKind, readonly string[]>> = {
  book: ['epub', 'pdf'],
  comic: ['cbz', 'cbr', 'pdf', 'epub'],
  manga: ['cbz', 'cbr', 'pdf', 'epub']
}

/** The formats of an audiobook, best first: M4B is made for books (chapters, one file). */
export const AUDIOBOOK_FORMATS: readonly string[] = ['m4b', 'm4a', 'mp3', 'flac', 'ogg', 'opus', 'aac', 'wma']

/** The place of an entry in the series it belongs to. */
export interface SeriesPlace {
  name: string
  /** First and last volume it holds; the same number twice for one volume. */
  from: number
  to: number
  /** It is the whole series in one book. */
  whole: boolean
}

export interface BookHit {
  /** 'ol:OL66554W' (an Open Library work) or 'al:30013' (an AniList manga). */
  id: string
  kind: BookKind
  title: string
  /** Writers (and artists for comics and manga), main one first; empty when unknown. */
  authors: string[]
  /** First published; null when unknown. */
  year: number | null
  /** `babi-img://` cover from the picture cache; null when there is none. */
  coverUrl: string | null
  /** null when it is no part of a series, or stands for the series with its volumes. */
  place: SeriesPlace | null
  mark: Mark
}

export interface BookSearch {
  hits: BookHit[]
  /** false: one of the catalogs has not answered, so books may be missing. Asking again picks up its answer. */
  complete: boolean
}

/** One volume of a series. */
export interface BookVolume {
  number: number
  /** The volume's own title; null when it only has a number. */
  title: string | null
  coverUrl: string | null
  mark: Mark
}

export interface BookDetails extends BookHit {
  /** Other names it goes by (original, romanised, translated), used to recognise copies. */
  otherTitles: string[]
  /** Absent when the catalog states the language of none of its names. */
  titlesIn?: TitlesIn
  /** Of a manga's authors, those who only wrote the novel it is drawn from; absent when there is none. */
  novelists?: string[]
  description: string | null
  /** The volumes of a series in order; null for a book on its own. */
  volumes: BookVolume[] | null
}

/** One printing of a book, as the catalog lists it; null = not said. */
export interface BookEdition {
  title: string
  publisher: string | null
  year: number | null
  /** ISO 639-1. */
  language: string | null
  /** "Paperback", "Hardcover": the catalog's own words. */
  format: string | null
  isbn: string | null
  pages: number | null
  coverUrl: string | null
}

export interface BookEditions {
  /** The ones most readers have first, then those with a cover, the newest first. */
  editions: BookEdition[]
  /** Entries the catalog has beyond these. */
  more: number
}

/** One file format an edition can be had in. */
export interface FoundFormat {
  /** What `grab.auto` is given back as `edition` to keep to this edition in this format. */
  id: string
  /** Lowercase; null = no copy's name says (torrents only). */
  format: string | null
  /** Size of its best copy. */
  sizeBytes: number | null
}

/**
 * An edition Auto can download: the copies Z-Library has of one printing, for an audiobook the torrents of one
 * reading, or for a comic or a manga the torrents of its scans. All null = not stated.
 */
export interface FoundEdition {
  id: string
  publisher: string | null
  year: number | null
  /** The site's own words, when they say something: "Collector's". */
  edition: string | null
  /** Who reads an audiobook aloud; null for text, or when no copy says. */
  reader: string | null
  /** An audiobook that is not the plain reading of the whole text; null for text, or when no copy says. */
  form: 'abridged' | 'dramatised' | null
  /** The scans of a comic or a manga shared as torrents, a manga's coloured ones apart; null for anything else. */
  scans: 'plain' | 'coloured' | null
  /** Its best torrent's name on the site: tells apart the readings that do not say who reads; null from Z-Library. */
  releaseName: string | null
  pages: number | null
  coverUrl: string | null
  /** Best first, never empty. */
  formats: FoundFormat[]
}

/** The Z-Library login, as the screens may know it. The password is never stored. */
export type ZlibraryStatus =
  | { loggedIn: false }
  | {
      loggedIn: true
      email: string
      /** Books this account may download a day, and how many it already did today; null when the site did not answer. */
      perDay: number | null
      today: number | null
    }

/** `refused` = the site knows the account but does not let apps log in with it. */
export type ZlibraryLogin = { ok: true; status: ZlibraryStatus } | { ok: false; reason: 'wrongLogin' | 'refused' | 'unreachable' }

/** The answer to "Z-Library's free downloads are used up for today" (SPEC › Books › The daily limit). */
export const ZLIBRARY_LIMIT_ANSWERS = ['loggedIn', 'notNow', 'never'] as const
export type ZlibraryLimitAnswer = (typeof ZLIBRARY_LIMIT_ANSWERS)[number]
