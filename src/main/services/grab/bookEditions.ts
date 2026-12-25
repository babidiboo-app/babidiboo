// Which printing each Z-Library copy of a book is, or which reading each torrent of an audiobook, so a person can
// choose one before Auto picks.
import { fold } from '@shared/fuzzy'
import type { FoundEdition } from '@shared/types'
import type { AudiobookMatch } from '../books/audio'
import { bookNumber } from '../books/editions'
import type { ZlibraryCopy } from '../zlibrary/types'

export interface CopyEdition extends FoundEdition {
  /** Its copies, in the order given: Z-Library ids, or the torrents' release keys. */
  ids: string[]
}

/** The value most copies state; the first one between equals. null = none states it. */
function mostCommon<T extends string | number>(values: (T | null)[]): T | null {
  const counts = new Map<T, number>()
  for (const value of values) if (value !== null && value !== '') counts.set(value, (counts.get(value) ?? 0) + 1)
  let best: T | null = null
  for (const [value, count] of counts) if (best === null || count > counts.get(best)!) best = value
  return best
}

/** "Collector's" says something; "1", "2nd" or "First Edition" does not help to choose. */
function inWords(edition: string | null): string | null {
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

/** The editions among `copies` (best first): the same book number first, then whatever would read the same on screen. */
export function groupEditions(copies: readonly ZlibraryCopy[]): CopyEdition[] {
  const byNumber = together(
    copies.map((c) => [c]),
    ([c]) => c!.identifiers.flatMap((code) => bookNumber(code) ?? [])
  )
  const byLabel = together(byNumber, (group) => {
    const { publisher, year, edition } = labelOf(group)
    return [`${fold(publisher ?? '')}|${year ?? ''}|${fold(edition ?? '')}`]
  })
  return byLabel.map((group) => ({ id: group[0]!.id, ...labelOf(group), reader: null, form: null, format: group[0]!.extension, copies: group.length, ids: group.map((c) => c.id) }))
}

/** The readings of an audiobook among its torrents (best first): the same reader, publisher and form. */
export function groupReadings(copies: readonly { key: string; match: AudiobookMatch }[]): CopyEdition[] {
  const readings = new Map<string, CopyEdition>()
  for (const { key, match } of copies) {
    const { reader, publisher, form } = match
    const same = `${fold(reader ?? '')}|${publisher ?? ''}|${form ?? ''}`
    const known = readings.get(same)
    if (known) {
      known.copies++
      known.ids.push(key)
    } else readings.set(same, { id: key, publisher, year: null, edition: null, reader, form, format: match.parsed.format, copies: 1, ids: [key] })
  }
  return [...readings.values()]
}
