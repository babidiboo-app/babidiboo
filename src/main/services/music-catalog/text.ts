// Small text helpers shared by search and the artist page.
import { numbersOf, typoGap } from '@shared/fuzzy'
import type { Credit } from './musicbrainz'

/** Lowercase, strip accents and punctuation, "&" spelled "and": "Rosalía" → "rosalia", "Simon & Garfunkel" → "simon and garfunkel". */
export function norm(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/** Normalised words of a name, without "the". */
export const words = (s: string): string[] => norm(s).split(' ').filter((w) => w && w !== 'the')

/** A word of 1–3 letters: often a joining word ("and", "et", "de", "of"), whatever the language. */
const isShort = (w: string): boolean => w.length <= 3

/** The words that must be found for a match: the longer ones, or all of them when every word is short ("U2", "AC/DC"). */
export function significant(ws: string[]): string[] {
  const long = ws.filter((w) => !isShort(w))
  return long.length ? long : ws
}

/**
 * Typos between two names, or null for another name: what the shared `typoGap` forgives, with
 * `wanted`'s length setting how many ("Linkin Parc" = "Linkin Park", "Nums" ≠ "Numb"), and any
 * short word in place of another: "Pride & Prejudice" = "pride and prejudice", "Orgueil & Préjugés"
 * = "orgueil et préjugés". Numbers must match ("Rocky II" ≠ "Rocky III"), and a name made only of
 * short words must be the same ("U2").
 */
export function nameGap(found: string, wanted: string): number | null {
  const x = norm(found).split(' ')
  const y = norm(wanted).split(' ')
  if (numbersOf(x.join(' ')) !== numbersOf(y.join(' '))) return null
  if (x.every(isShort)) return typoGap(found, wanted) === 0 ? 0 : null
  // Short words in the same place are joining words: either will do.
  const keep = (ws: string[], other: string[]): string[] => (x.length === y.length ? ws.filter((w, i) => !(isShort(w) && isShort(other[i]!))) : ws)
  return typoGap(keep(x, y).join(' '), keep(y, x).join(' '))
}

export const sameName = (found: string, wanted: string): boolean => nameGap(found, wanted) !== null

/** Escapes Lucene query syntax so user text is searched as words. */
export const lucene = (s: string): string => s.replace(/([+\-&|!(){}[\]^"~*?:\\/])/g, '\\$1')

export const creditName = (credit: Credit = []): string => credit.map((c) => c.name + (c.joinphrase ?? '')).join('')

const GUEST_JOIN = /\b(with|feat|ft|featuring)\b/i

/** The credit without its guests ("Stromae with Angel Haze" → "Stromae"), or undefined when it names none. */
export function creditBeforeGuests(credit: Credit = []): string | undefined {
  const last = credit.findIndex((c) => GUEST_JOIN.test(c.joinphrase ?? ''))
  if (last === -1) return undefined
  return creditName(credit.slice(0, last)) + credit[last]!.name
}

/** The song's name without "(live)", "- remix" and the like, so a version sits under its original. */
export const baseTitle = (t: string): string => norm(t.replace(/\s*[([].*?[)\]]\s*/g, ' ').replace(/\s+-\s+.*$/, ''))

/** Title as ListenBrainz spells it, for matching play counts: case and curly quotes folded. */
export const playsKey = (t: string): string => t.toLowerCase().replace(/[’']/g, "'").trim()
