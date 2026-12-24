// Column sorting for the Interactive list. The list main sends is already in the app's own order
// (best match first); sorting only re-orders what is on screen, it never changes which copy is "Best match".
import type { ReleaseRow } from '@shared/types'

export type SortKey = 'quality' | 'size' | 'trust' | 'site'

/** `reversed` = the second click. No sort at all (the third click) is `null`, the app's own order. */
export interface Sort {
  key: SortKey
  reversed: boolean
}

/** The direction a first click sorts in: bigger-is-better columns go high to low, size and site low to high. */
const ASCENDING_FIRST: Record<SortKey, boolean> = { quality: false, size: true, trust: false, site: true }

/** First click: natural direction. Second: reversed. Third: back to the app's own order. Another column starts over. */
export function nextSort(current: Sort | null, key: SortKey): Sort | null {
  if (!current || current.key !== key) return { key, reversed: false }
  return current.reversed ? null : { key, reversed: true }
}

/** True when the arrow should point up (small to big, A to Z). */
export function isAscending(sort: Sort): boolean {
  return ASCENDING_FIRST[sort.key] !== sort.reversed
}

function valueOf(row: ReleaseRow, key: SortKey): number | string | null {
  switch (key) {
    case 'quality':
      return row.qualityPips
    case 'size':
      // What is downloaded: one episode's share of a pack, when that is known.
      return row.fit?.episodeBytes ?? row.sizeBytes
    case 'trust':
      return row.trust === null ? null : row.trustPips
    case 'site':
      return row.site
  }
}

/** A new array: copies with no value for the column (no size, no trust) always stay last; ties keep the app's order. */
export function sortRows(rows: readonly ReleaseRow[], sort: Sort | null, locale: string): ReleaseRow[] {
  if (!sort) return [...rows]
  const ascending = isAscending(sort)
  return [...rows].sort((a, b) => {
    const x = valueOf(a, sort.key)
    const y = valueOf(b, sort.key)
    if (x === null || y === null) return x === y ? 0 : x === null ? 1 : -1
    const order = typeof x === 'string' && typeof y === 'string' ? x.localeCompare(y, locale, { sensitivity: 'base' }) : Number(x) - Number(y)
    return ascending ? order : -order
  })
}
