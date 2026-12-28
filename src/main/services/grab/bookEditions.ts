// Which printing each Z-Library copy of a book is, which reading each torrent of an audiobook, or whether the scans of
// a comic or a manga are coloured, so a person can choose one before Auto picks.
import { fold } from '@shared/fuzzy'
import type { FoundEdition, FoundFormat } from '@shared/types'
import type { AudiobookMatch } from '../books/audio'
import { bookNumber, publisherKey } from '../books/editions'
import type { BookMatch } from '../books/types'
import type { ZlibraryCopy } from '../zlibrary/types'

export interface CopyEdition extends FoundEdition {
  /** Its copies, in the order given; `id` is a Z-Library id, or a torrent's release key. */
  copies: FoundFormat[]
}

/** One button per format: its best copy. */
const formatsOf = (copies: readonly FoundFormat[]): FoundFormat[] => copies.filter((copy, i) => copies.findIndex((other) => other.format === copy.format) === i)

/** The value most copies state; the first one between equals. null = none states it. */
function mostCommon<T extends string | number>(values: (T | null)[]): T | null {
  const counts = new Map<T, number>()
  for (const value of values) if (value !== null && value !== '') counts.set(value, (counts.get(value) ?? 0) + 1)
  let best: T | null = null
  for (const [value, count] of counts) if (best === null || count > counts.get(best)!) best = value
  return best
}

/** "Collector's" says something; "1", "2nd" or "First Edition" does not help to choose. */
export function inWords(edition: string | null): string | null {
  const said = (edition ?? '').replace(/\d+\w*|\b(?:edition|ed|first|second|third)\b/gi, ' ')
  return /\p{L}{3}/u.test(said) ? edition!.trim() : null
}

/** Puts the copies sharing a key together, keeping the order they came in. */
function together(groups: ZlibraryCopy[][], keysOf: (group: ZlibraryCopy[]) => string[]): ZlibraryCopy[][] {
  const at = new Map<string, number>()
  const joined: (ZlibraryCopy[] | null)[] = []
  for (const group of groups) {
    const keys = keysOf(group)
    const same = [...new Set(keys.flatMap((key) => at.get(key) ?? []))].sort((a, b) => a - b)
    const mine = same[0] ?? joined.length
    joined[mine] = [...same.flatMap((i) => joined[i] ?? []), ...group]
    for (const i of same.slice(1)) {
      joined[i] = null
      for (const [key, index] of at) if (index === i) at.set(key, mine)
    }
    for (const key of keys) at.set(key, mine)
  }
  return joined.filter((group) => group !== null)
}

const labelOf = (group: ZlibraryCopy[]) => ({
  publisher: mostCommon(group.map((c) => c.publisher)),
  year: mostCommon(group.map((c) => c.year)),
  edition: mostCommon(group.map((c) => inWords(c.edition)))
})

/**
 * The editions among `copies` (best first): the same book number first, then whatever would read the same on screen.
 * Those that name their publisher come first: the others leave a person nothing to choose by.
 * `printings`: the numbers of one printing each (its paperback, its EPUB), known from the catalog.
 */
export function groupEditions(copies: readonly ZlibraryCopy[], printings: readonly (readonly string[])[]): CopyEdition[] {
  const printing = new Map(printings.flatMap((numbers) => numbers.map((number) => [number, numbers[0]!])))
  const byNumber = together(
    copies.map((c) => [c]),
    ([c]) =>
      c!.identifiers.flatMap((code) => {
        const number = bookNumber(code)
        return number === null ? [] : (printing.get(number) ?? number)
      })
  )
  const byLabel = together(byNumber, (group) => {
    const { publisher, year, edition } = labelOf(group)
    return [`${publisherKey(publisher)}|${year ?? ''}|${fold(edition ?? '')}`]
  })
  const editions = byLabel.map((group): CopyEdition => {
    const copies = group.map((c) => ({ id: c.id, format: c.extension, sizeBytes: c.sizeBytes }))
    return {
      id: group[0]!.id,
      ...labelOf(group),
      reader: null,
      form: null,
      scans: null,
      releaseName: null,
      pages: mostCommon(group.map((c) => c.pages)),
      coverUrl: group.find((c) => c.coverUrl !== null)?.coverUrl ?? null,
      formats: formatsOf(copies),
      copies
    }
  })
  return editions.sort((a, b) => Number(a.publisher === null) - Number(b.publisher === null))
}

/** The scans of a comic or a manga among its torrents (best first): the plain ones, and a manga's coloured ones. */
export function groupScans(torrents: readonly { key: string; name: string; sizeBytes: number | null; match: BookMatch }[]): CopyEdition[] {
  return (['plain', 'coloured'] as const).flatMap((scans) => {
    const [first, ...others] = torrents.filter(({ match }) => match.coloured === (scans === 'coloured'))
    if (!first) return []
    // A pack's size is not that of the volume taken out of it.
    const copies = [first, ...others].map(({ key, sizeBytes, match }) => ({ id: key, format: match.parsed.format, sizeBytes: match.pack || match.maybeWhole ? null : sizeBytes }))
    return [{ id: first.key, publisher: null, year: null, edition: null, reader: null, form: null, scans, releaseName: first.name, pages: null, coverUrl: null, formats: formatsOf(copies), copies }]
  })
}

/** The readings of an audiobook among its torrents (best first): the same reader, publisher and form. */
export function groupReadings(torrents: readonly { key: string; name: string; sizeBytes: number | null; match: AudiobookMatch }[]): CopyEdition[] {
  const readings = new Map<string, CopyEdition>()
  for (const { key, name, sizeBytes, match } of torrents) {
    const { reader, publisher, form } = match
    const copy = { id: key, format: match.parsed.format, sizeBytes }
    const same = `${fold(reader ?? '')}|${publisher ?? ''}|${form ?? ''}`
    const known = readings.get(same)
    if (known) known.copies.push(copy)
    else readings.set(same, { id: key, publisher, year: null, edition: null, reader, form, scans: null, releaseName: name, pages: null, coverUrl: null, formats: [], copies: [copy] })
  }
  return [...readings.values()].map((reading) => ({ ...reading, formats: formatsOf(reading.copies) }))
}
