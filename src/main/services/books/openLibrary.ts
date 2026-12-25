// Open Library: the catalog of books and comics (openlibrary.org/dev/docs/api/search).
import type { Language } from '@shared/types'
import { fold, typoCount } from '@shared/fuzzy'
import { normalLanguage } from '@shared/tracks'
import type { PoliteClient } from '../../http/polite'
import { bookNumber, type CatalogEdition } from './editions'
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
  /** Series the entry says it belongs to. */
  series: string[]
  /** Its place in the first of them. */
  position: number | null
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
  editions?: { docs?: { title?: string }[] }
}

interface RawEdition {
  title?: string
  languages?: { key?: string }[]
  publishers?: string[]
  publish_date?: string
  isbn_10?: string[]
  isbn_13?: string[]
  identifiers?: { amazon?: string[] }
  physical_format?: string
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
    title,
    publisher: raw.publishers?.[0]?.trim() || null,
    year: Number(/\b(?:1[4-9]|20)\d\d\b/.exec(raw.publish_date ?? '')?.[0]) || null,
    language: code === undefined ? null : (LIBRARY_CODES[code] ?? normalLanguage(code)),
    format: raw.physical_format?.replace(/[[\]]/g, '').trim() || null,
    isbn: isbns[0] ?? null,
    numbers: [...new Set([...isbns, ...(raw.identifiers?.amazon ?? [])].flatMap((number) => bookNumber(number) ?? []))]
  }
}

const ORIGIN = 'https://openlibrary.org'
const FIELDS =
  'key,title,subtitle,author_name,author_alternative_name,first_publish_year,edition_count,readinglog_count,cover_i,series_name,series_position,subject,editions,editions.title'
const TIMEOUT_MS = 25_000
const COMIC = /comic books|comics|graphic nov|bandes? dessin/i
const MANGA = /(?<!\p{L})manga(?!\p{L})/iu
const SERIES_TAG = /^series:\s*/i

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

function workOf(raw: RawWork): Work | null {
  const id = /^\/works\/(OL\d{1,12}W)$/.exec(raw.key ?? '')?.[1]
  const title = raw.title?.trim()
  if (!id || !title) return null
  const subjects = raw.subject ?? []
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
    coverId: raw.cover_i && raw.cover_i > 0 ? raw.cover_i : null,
    series: [...(raw.series_name ?? []), ...subjects.filter((s) => SERIES_TAG.test(s)).map((s) => s.replace(SERIES_TAG, '').replaceAll('_', ' '))],
    position: raw.series_name?.length && Number.isInteger(position) && position >= 0 ? position : null,
    kind: kindOf(subjects),
    editionTitle: editionTitleOf(title, raw.editions?.docs?.[0]?.title)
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
const APP_LANGUAGES = ['en', 'fr', 'de', 'nl']

/** The names a book was published under, the usual ones of each app language first. */
export function usualTitles(editions: readonly CatalogEdition[]): string[] {
  const byLanguage = new Map<string, Map<string, { title: string; count: number }>>()
  for (const edition of editions) {
    // "Orgueil et préjugés (French Edition)"
    const title = edition.title.replace(/\s*[([][^)\]]*[)\]]\s*/g, ' ').trim()
    if (!title) continue
    const language = edition.language ?? ''
    let titles = byLanguage.get(language)
    if (!titles) byLanguage.set(language, (titles = new Map()))
    const key = fold(title)
    const seen = titles.get(key)
    if (seen) seen.count++
    else titles.set(key, { title, count: 1 })
  }
  return APP_LANGUAGES.flatMap((language) =>
    [...(byLanguage.get(language)?.values() ?? [])]
      .sort((a, b) => b.count - a.count)
      .slice(0, 3)
      .map((t) => t.title)
  )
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
