// The editions of a book as the catalog lists them: the same printing entered twice is shown once.
import type { BookEdition } from '@shared/types'
import { fold } from '@shared/fuzzy'

/** One printing as Open Library has it. */
export interface CatalogEdition extends BookEdition {
  /** 26747161 of 'OL26747161M'. */
  id: number | null
  /** Every code it carries, one spelling per book number: see `bookNumber`. */
  numbers: string[]
}

/**
 * One spelling for the numbers that name the same book: an old ISBN and its 13-digit form differ by the prefix and
 * the last digit only. Codes that are neither an ISBN nor an Amazon number → null.
 */
export function bookNumber(code: string): string | null {
  const plain = code.replace(/[\s-]/g, '').toUpperCase()
  if (/^B0[0-9A-Z]{8}$/.test(plain) || /^979\d{10}$/.test(plain)) return plain
  if (/^978\d{10}$/.test(plain)) return plain.slice(3, 12)
  return /^\d{9}[\dX]$/.test(plain) ? plain.slice(0, 9) : null
}

const COMPANY = /\b(?:publish(?:ers?|ing)|limited|ltd|inc|llc|co|company|corp|group|uk|usa)\b/g

/** One spelling for a publisher: "HarperCollins UK" and "HarperCollins Publishers Ltd" are HarperCollins. */
export function publisherKey(publisher: string | null): string {
  const name = fold(publisher ?? '')
  return name.replace(COMPANY, ' ').replace(/ +/g, ' ').trim() || name
}

/** The first entry, completed by the other one. */
function joined(a: CatalogEdition, b: CatalogEdition): CatalogEdition {
  return {
    id: a.id,
    title: a.title,
    publisher: a.publisher ?? b.publisher,
    year: a.year ?? b.year,
    language: a.language ?? b.language,
    format: a.format ?? b.format,
    isbn: a.isbn ?? b.isbn,
    pages: a.pages ?? b.pages,
    coverUrl: a.coverUrl ?? b.coverUrl,
    numbers: [...new Set([...a.numbers, ...b.numbers])]
  }
}

/** Each printing once, at the place of the first entry that is it. */
export function mergeEditions(entries: readonly CatalogEdition[]): CatalogEdition[] {
  const listed: (CatalogEdition | null)[] = []
  const byKey = new Map<string, number>()
  for (const entry of entries) {
    const keys = entry.numbers.length > 0 ? entry.numbers : [[entry.publisher, entry.year, entry.language, entry.format, entry.title].map((part) => fold(String(part ?? ''))).join('|')]
    let merged = entry
    let at = listed.length
    for (const same of new Set(keys.flatMap((key) => byKey.get(key) ?? []))) {
      const other = listed[same]
      if (!other) continue
      merged = same < at ? joined(other, merged) : joined(merged, other)
      listed[same] = null
      at = Math.min(at, same)
    }
    listed[at] = merged
    for (const key of [...keys, ...merged.numbers]) byKey.set(key, at)
  }
  return listed.filter((edition) => edition !== null)
}

/**
 * Each printing once: those of `mostRead` in its order, then those with a cover, the newest first. One without a
 * cover that reads like another on screen is left out.
 */
export function listEditions(entries: readonly CatalogEdition[], mostRead: readonly number[]): BookEdition[] {
  const places = new Map(mostRead.map((id, place) => [id, place]))
  const place = ({ id }: CatalogEdition): number => (id === null ? undefined : places.get(id)) ?? mostRead.length
  const ordered = [...entries].sort((a, b) => place(a) - place(b) || Number(b.coverUrl !== null) - Number(a.coverUrl !== null) || (b.year ?? 0) - (a.year ?? 0))
  const read = new Set<string>()
  return mergeEditions(ordered).flatMap(({ id: _id, numbers: _numbers, ...edition }) => {
    const { publisher, year, language, format, pages } = edition
    const label = [publisherKey(publisher), year, language, fold(format ?? ''), pages].join('|')
    if (edition.coverUrl === null && read.has(label)) return []
    read.add(label)
    return edition
  })
}
