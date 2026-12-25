// The editions of a book as the catalog lists them: the same printing entered twice is shown once.
import type { BookEdition } from '@shared/types'
import { fold } from '@shared/fuzzy'

/** One printing as Open Library has it. */
export interface CatalogEdition extends BookEdition {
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

/** The entry that says the most, completed by the other one. */
function joined(a: CatalogEdition, b: CatalogEdition): CatalogEdition {
  return {
    title: a.title,
    publisher: a.publisher ?? b.publisher,
    year: a.year ?? b.year,
    language: a.language ?? b.language,
    format: a.format ?? b.format,
    isbn: a.isbn ?? b.isbn,
    numbers: [...new Set([...a.numbers, ...b.numbers])]
  }
}

/** Each printing once, the newest first; an entry without a year comes last. */
export function listEditions(entries: readonly CatalogEdition[]): BookEdition[] {
  const listed: (CatalogEdition | null)[] = []
  const byKey = new Map<string, number>()
  for (const entry of entries) {
    const keys = entry.numbers.length > 0 ? entry.numbers : [[entry.publisher, entry.year, entry.language, entry.format, entry.title].map((part) => fold(String(part ?? ''))).join('|')]
    let merged = entry
    let at = listed.length
    for (const same of new Set(keys.flatMap((key) => byKey.get(key) ?? []))) {
      const other = listed[same]
      if (!other) continue
      merged = joined(other, merged)
      listed[same] = null
      at = same
    }
    listed[at] = merged
    for (const key of [...keys, ...merged.numbers]) byKey.set(key, at)
  }
  return listed
    .filter((edition) => edition !== null)
    .sort((a, b) => (b.year ?? 0) - (a.year ?? 0))
    .map(({ numbers: _numbers, ...edition }) => edition)
}
