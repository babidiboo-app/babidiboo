// Open Library: the catalog of books and comics (openlibrary.org/dev/docs/api/search).
import { BOOK_LANGUAGES, type Language, type TitlesIn } from '@shared/types'
import { fold, typoCount } from '@shared/fuzzy'
import { normalLanguage } from '@shared/tracks'
import type { PoliteClient } from '../../http/polite'
import { bookNumber, type CatalogEdition } from './editions'
import { openLibraryCover } from './images'
import { isLatin } from './labels'

/** One entry ("work"): a book, or a single volume of a series. */
export interface Work {
  /** 'OL66554W' */
  id: string
  title: string
  subtitle: string | null
  authors: string[]
  /** Every spelling of the authors' names, folded with the words in order: the same people whatever the script. */
  authorKeys: Set<string>
  year: number | null
  editions: number
  readers: number
  coverId: number | null
  /** Cover of the edition in the app's language, or the one the search words found. */
  editionCoverId: number | null
  /** Series the entry says it belongs to. */
  series: string[]
  /** Its place in the first of them. */
  position: number | null
  /** The volumes of it the entry holds ("1-3"); null when it does not say. */
  span: { from: number; to: number } | null
  kind: 'book' | 'comic' | 'manga'
  /** The edition in the app's language, or the one the search words found. */
  editionTitle: string | null
}

interface RawWork {
  key?: string
  title?: string
  subtitle?: string
  author_name?: string[]
  author_alternative_name?: string[]
  first_publish_year?: number
  edition_count?: number
  readinglog_count?: number
  cover_i?: number
  series_name?: string[]
  series_position?: (string | number)[]
  subject?: string[]
  editions?: { docs?: { title?: string; cover_i?: number }[] }
}

interface RawEdition {
  key?: string
  title?: string
  languages?: { key?: string }[]
  publishers?: string[]
  publish_date?: string
  isbn_10?: string[]
  isbn_13?: string[]
  identifiers?: { amazon?: string[] }
  physical_format?: string
  number_of_pages?: number
  /** -1 stands for a removed cover. */
  covers?: (number | null)[]
}

/** The catalog writes languages the way libraries do: these have another code everywhere else. */
const LIBRARY_CODES: Record<string, string> = {
  fre: 'fr', ger: 'de', dut: 'nl', chi: 'zh', cze: 'cs', gre: 'el', rum: 'ro', per: 'fa', ice: 'is', slo: 'sk', alb: 'sq',
  arm: 'hy', baq: 'eu', bur: 'my', geo: 'ka', mac: 'mk', mao: 'mi', may: 'ms', tib: 'bo', wel: 'cy', scr: 'hr', scc: 'sr'
}

function editionOf(raw: RawEdition): CatalogEdition | null {
  const title = raw.title?.trim()
  if (!title) return null
  const code = raw.languages?.[0]?.key?.replace('/languages/', '')
  const isbns = [...(raw.isbn_13 ?? []), ...(raw.isbn_10 ?? [])]
  return {
    id: Number(/^\/books\/OL(\d{1,12})M$/.exec(raw.key ?? '')?.[1]) || null,
    title,
    publisher: raw.publishers?.[0]?.trim() || null,
    year: Number(/\b(?:1[4-9]|20)\d\d\b/.exec(raw.publish_date ?? '')?.[0]) || null,
    language: code === undefined ? null : (LIBRARY_CODES[code] ?? normalLanguage(code)),
    format: raw.physical_format?.replace(/[[\]]/g, '').trim() || null,
    isbn: isbns[0] ?? null,
    pages: raw.number_of_pages && raw.number_of_pages > 0 ? raw.number_of_pages : null,
    coverUrl: openLibraryCover(raw.covers?.find((cover) => cover !== null && cover > 0) ?? null),
    numbers: [...new Set([...isbns, ...(raw.identifiers?.amazon ?? [])].flatMap((number) => bookNumber(number) ?? []))]
  }
}

const ORIGIN = 'https://openlibrary.org'
const FIELDS =
  'key,title,subtitle,author_name,author_alternative_name,first_publish_year,edition_count,readinglog_count,cover_i,series_name,series_position,subject,editions,editions.title,editions.cover_i'
const TIMEOUT_MS = 25_000
/** The last two are the libraries' shelf numbers for comics: "741.5/973", "Pn6728.b36 m547 2005". */
const COMIC = /comic books|comics|graphic nov|bandes? dessin|^741\.5|^pn67\d\d/i
const MANGA = /(?<!\p{L})manga(?!\p{L})/iu
const SERIES_TAG = /^series:\s*/i
/** "Little Nemo In Slumberland HC Volume 1": how a comic is bound is no part of its name. */
const BINDING = /\s+\(?(?:HC|SC|TPB|Hardcover)\)?(?=\s*$|[,:]|\s+(?:Vol|#))/

/** "Uderzo, Albert" and "Albert Uderzo" alike. */
export const personKey = (name: string): string => fold(name).split(' ').sort().join(' ')

/** The one author's name in Latin letters: the spelling nearest to all the others, so no nickname or typo. */
function readableAuthors(names: string[], alternatives: readonly string[]): string[] {
  if (names.length !== 1 || isLatin(names[0]!)) return names
  const latin = [...new Set(alternatives.filter(isLatin))].slice(0, 40)
  let best: { name: string; distance: number } | null = null
  for (const name of latin) {
    const distance = latin.reduce((sum, other) => sum + typoCount(personKey(name), personKey(other)), 0)
    if (!best || distance < best.distance) best = { name, distance }
  }
  return best ? [best.name] : names
}

function kindOf(subjects: readonly string[]): Work['kind'] {
  if (subjects.some((s) => /^form:manga/i.test(s))) return 'manga'
  const drawn = subjects.filter((s) => COMIC.test(s) || MANGA.test(s))
  // A novel gets one stray comics subject from its adaptation, among dozens of its own.
  if (drawn.length === 0 || drawn.length * 20 < subjects.length) return 'book'
  return drawn.some((s) => MANGA.test(s)) ? 'manga' : 'comic'
}

/** Null when it is the book's own title with a date of printing after it: "Brionne by Louis L'Amour (1984-10-01)" is no answer to "1984". */
function editionTitleOf(title: string, edition: string | undefined): string | null {
  const said = edition?.trim()
  if (!said) return null
  const rest = fold(said).startsWith(`${fold(title)} `) ? fold(said).slice(fold(title).length) : ''
  return /\b(?:1[5-9]|20)\d\d\b/.test(rest) ? null : said
}

/** "1-3" → 1 to 3, "2" → 2 to 2. */
function spanOf(position: string | number | undefined): Work['span'] {
  const said = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(String(position ?? '').trim())
  if (!said) return null
  const from = Number(said[1])
  const to = Number(said[2] ?? from)
  return from >= 1 && to >= from ? { from, to } : null
}

const coverNumber = (cover: number | undefined): number | null => (cover && cover > 0 ? cover : null)

function workOf(raw: RawWork): Work | null {
  const id = /^\/works\/(OL\d{1,12}W)$/.exec(raw.key ?? '')?.[1]
  const subjects = raw.subject ?? []
  const kind = kindOf(subjects)
  const named = (said: string | undefined): string | undefined => (kind === 'comic' ? said?.trim().replace(BINDING, '') : said?.trim())
  const title = named(raw.title)
  if (!id || !title) return null
  const names = raw.author_name ?? []
  const alternatives = raw.author_alternative_name ?? []
  const position = Number(raw.series_position?.[0] ?? NaN)
  return {
    id,
    title,
    subtitle: raw.subtitle?.trim() || null,
    authors: readableAuthors(names, alternatives),
    authorKeys: new Set([...names, ...alternatives].map(personKey).filter(Boolean)),
    year: raw.first_publish_year ?? null,
    editions: raw.edition_count ?? 0,
    readers: raw.readinglog_count ?? 0,
    coverId: coverNumber(raw.cover_i),
    editionCoverId: coverNumber(raw.editions?.docs?.[0]?.cover_i),
    series: [...(raw.series_name ?? []), ...subjects.filter((s) => SERIES_TAG.test(s)).map((s) => s.replace(SERIES_TAG, '').replaceAll('_', ' '))],
    position: raw.series_name?.length && Number.isInteger(position) && position >= 0 ? position : null,
    span: raw.series_name?.length ? spanOf(raw.series_position?.[0]) : null,
    kind,
    editionTitle: editionTitleOf(title, named(raw.editions?.docs?.[0]?.title))
  }
}

/** Words only: the search reads punctuation and capital AND, OR, NOT as commands. */
export const plainWords = (text: string): string =>
  text
    .replace(/[+\-!(){}[\]^"~*?:\\/&|]+/g, ' ')
    .replace(/(?<!\S)(?:AND|OR|NOT|TO)(?!\S)/g, (word) => word.toLowerCase())
    .replace(/\s+/g, ' ')
    .trim()

const anyOf = (names: readonly string[]): string => `(${names.map((name) => `"${plainWords(name)}"`).join(' OR ')})`

export interface OpenLibrary {
  search(query: string, language: Language): Promise<Work[]>
  /** `search` with every longer word allowed one typo. */
  searchForgiving(query: string, language: Language): Promise<Work[]>
  work(id: string, language: Language): Promise<Work | null>
  /** Entries named like the series, by one of its authors (or any manga, when `manga`). */
  seriesEntries(titles: readonly string[], authors: readonly string[], manga: boolean, language: Language): Promise<Work[]>
  description(id: string): Promise<string | null>
  /** EDITIONS_PAGE of an entry's editions from `offset` on, and how many it has in all. */
  editions(id: string, offset: number): Promise<{ size: number; entries: CatalogEdition[] }>
}

export const EDITIONS_PAGE = 300

/** The names a book was usually published under in each language, going by the language its editions state. */
export function usualTitles(editions: readonly CatalogEdition[]): TitlesIn {
  const byLanguage = new Map<string, Map<string, { title: string; count: number }>>()
  for (const edition of editions) {
    // "Orgueil et préjugés (French Edition)"
    const title = edition.title.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').trim()
    const { language } = edition
    if (!title || language === null) continue
    let titles = byLanguage.get(language)
    if (!titles) byLanguage.set(language, (titles = new Map()))
    const key = fold(title)
    const seen = titles.get(key)
    if (seen) seen.count++
    else titles.set(key, { title, count: 1 })
  }
  const usual: TitlesIn = {}
  for (const language of BOOK_LANGUAGES) {
    const titles = byLanguage.get(language)
    if (!titles) continue
    usual[language] = [...titles.values()]
      .sort((a, b) => b.count - a.count)
      .slice(0, 3)
      .map((t) => t.title)
  }
  return usual
}

export function createOpenLibrary(http: PoliteClient): OpenLibrary {
  async function find(q: string, limit: number, language: Language): Promise<Work[]> {
    const params = new URLSearchParams({ q, limit: String(limit), lang: language, fields: FIELDS })
    const answer = await http.json<{ docs?: RawWork[] }>({ url: `${ORIGIN}/search.json?${params.toString()}`, timeoutMs: TIMEOUT_MS })
    return (answer.docs ?? []).flatMap((raw) => workOf(raw) ?? [])
  }

  return {
    search: (query, language) => find(plainWords(query), 100, language),
    searchForgiving: (query, language) => find(plainWords(query).replace(/[\p{L}]{5,}/gu, '$&~1'), 40, language),
    work: async (id, language) => (await find(`key:/works/${id}`, 1, language))[0] ?? null,
    seriesEntries(titles, authors, manga, language) {
      const by = [...(manga ? ['subject:manga'] : []), ...(authors.length > 0 ? [`author:${anyOf(authors)}`] : [])]
      return find(`title:${anyOf(titles)}${by.length > 0 ? ` (${by.join(' OR ')})` : ''}`, manga ? 300 : 200, language)
    },
    async description(id) {
      const work = await http.json<{ description?: string | { value?: string } }>({ url: `${ORIGIN}/works/${id}.json`, timeoutMs: TIMEOUT_MS })
      const text = typeof work.description === 'string' ? work.description : work.description?.value
      // Links to the source and lists of other editions follow the text itself.
      return (
        text
          ?.split(/\r?\n\s*(?:-{3,}|\*{3,}|\[\d+\]:)|\(\[?source|\[source\]/i)[0]!
          .replace(/\[([^\]]+)\](?:\([^)]*\)|\[\d+\])/g, '$1')
          .trim() || null
      )
    },
    async editions(id, offset) {
      const page = offset === 0 ? '' : `&offset=${offset}`
      const answer = await http.json<{ size?: number; entries?: RawEdition[] }>({ url: `${ORIGIN}/works/${id}/editions.json?limit=${EDITIONS_PAGE}${page}`, timeoutMs: TIMEOUT_MS })
      const entries = answer.entries ?? []
      // Kept for an hour: only what is shown, not the whole entry.
      return { size: answer.size ?? offset + entries.length, entries: entries.flatMap((raw) => editionOf(raw) ?? []) }
    }
  }
}
