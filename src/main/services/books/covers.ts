// Which cover stands for a book. The catalog shows the cover of any edition, often an obscure one: the list shipped
// with the app (scripts/release/book-covers.mjs) knows the good ones of the books people read.
import { readFileSync } from 'node:fs'
import type { Language } from '@shared/types'
import type { Work } from './openLibrary'

type ByLanguage = Partial<Record<Language, Record<string, number>>>

/** Books are named by the number in 'OL66554W'. */
export interface BookCovers {
  /** Cover picked by eye; 0 = every one looked at was spoiled. */
  chosen: ByLanguage
  /** Cover of the edition most readers have. */
  common: ByLanguage
  /** Editions most readers have, most read first: the number in 'OL26747161M'. */
  editions: Record<string, number[]>
}

export function loadCovers(file: string): BookCovers {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as BookCovers
  } catch (error) {
    // The catalog's own covers still show.
    console.error(`[books] no cover list: ${String(error)}`)
    return { chosen: {}, common: {}, editions: {} }
  }
}

const numberOf = (workId: string): string => workId.slice(2, -1)

/** The best cover known for a book standing under these entries, in the app's language when there is one. */
export function coverOf(covers: BookCovers, works: readonly Work[], language: Language): number | null {
  for (const code of new Set([language, 'en'] as const)) {
    for (const list of [covers.chosen[code], covers.common[code]]) {
      for (const work of works) {
        const cover = list?.[numberOf(work.id)]
        if (cover) return cover
      }
    }
  }
  return works.find((work) => work.editionCoverId !== null)?.editionCoverId ?? works.find((work) => work.coverId !== null)?.coverId ?? null
}

/** The editions most readers have of a book standing under these entries, most read first. */
export const mostReadEditions = (covers: BookCovers, workIds: readonly string[]): number[] => workIds.flatMap((id) => covers.editions[numberOf(id)] ?? [])
