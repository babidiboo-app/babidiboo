// How every search and name comparison forgives typing (SPEC "Search and name matching — always
// forgiving"): case, accents, punctuation, spacing and word order never count; a typo or two does
// not either (a letter wrong, missing, extra, or two swapped), fewer on short names; numbers never
// bend. Pure, shared by the main process and the screens.

/** Lower case, no accents, apostrophes of every shape dropped, "&" read "and", other punctuation one space. */
export function fold(text: string): string {
  return text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/['’‘`´ʼ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

/**
 * Typos a name of this many letters may carry: one per eight letters, two at most. "Numb" and
 * "Meteor" allow none, "Spidreman" and "Linkin Parc" one, "Le Seigneur des anaux" two.
 */
export const allowedTypos = (letters: number): number => Math.min(2, Math.floor(letters / 8))

/** Letters to add, drop or change, or neighbours to swap, to turn `a` into `b` (each counts one). */
export function typoCount(a: string, b: string): number {
  if (a === b) return 0
  let before: number[] = []
  let row = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      let best = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) best = Math.min(best, before[j - 2]! + 1)
      next[j] = best
    }
    before = row
    row = next
  }
  return row[b.length]!
}

/** Two letters or more of roman numerals: "ii", "iv", "xiv". Single letters are words ("X-Men", "I, Robot"). */
const ROMAN = /^(?=[ivx]{2,}$)x{0,3}(?:ix|iv|v?i{0,3})$/

/** The number words of a folded name, sorted: "rocky ii" → "ii", "part 1" → "1". Two names with different ones are different things. */
export const numbersOf = (folded: string): string =>
  folded
    .split(' ')
    .filter((word) => /^\d+$/.test(word) || ROMAN.test(word))
    .sort()
    .join(' ')

const squeeze = (folded: string): string => folded.replaceAll(' ', '')

/**
 * How many typos `found` is away from the name `wanted`, or null when it is another name: too many
 * typos for the length of `wanted`, or other numbers. Capitals, accents, punctuation, spacing and
 * word order are free ("Park, Linkin" = "linkin park").
 */
export function typoGap(found: string, wanted: string): number | null {
  const a = fold(found)
  const b = fold(wanted)
  if (numbersOf(a) !== numbersOf(b)) return null
  const flatA = squeeze(a)
  const flatB = squeeze(b)
  if (flatA === flatB) return 0
  const allowed = allowedTypos(flatB.length)
  const reordered = typoCount(a.split(' ').sort().join(''), b.split(' ').sort().join(''))
  const gap = Math.min(typoCount(flatA, flatB), reordered)
  return gap <= allowed ? gap : null
}

/** The same name, give or take what `typoGap` forgives. */
export const sameName = (found: string, wanted: string): boolean => typoGap(found, wanted) !== null

/** The squeezed text and where each of its words begins. */
function wordStarts(folded: string): { flat: string; starts: Set<number> } {
  const starts = new Set<number>()
  let at = 0
  for (const word of folded.split(' ')) {
    if (!word) continue
    starts.add(at)
    at += word.length
  }
  return { flat: squeeze(folded), starts }
}

/** Fewest typos for `typed` to read as a stretch of `flat` that begins where a word begins. */
function typosFromWordStart(typed: string, flat: string, starts: Set<number>): number {
  // Row i, column j: typos to match the first i typed letters with a stretch of `flat` ending at j
  // and beginning at a word start (Sellers' search, with swaps).
  const far = typed.length + 1
  let before: number[] = []
  let row = Array.from({ length: flat.length + 1 }, (_, j) => (starts.has(j) ? 0 : far))
  for (let i = 1; i <= typed.length; i++) {
    const next = [starts.has(0) ? i : far]
    for (let j = 1; j <= flat.length; j++) {
      let best = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (typed[i - 1] === flat[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && typed[i - 1] === flat[j - 2] && typed[i - 2] === flat[j - 1]) best = Math.min(best, before[j - 2]! + 1)
      next[j] = best
    }
    before = row
    row = next
  }
  return Math.min(...row)
}

/**
 * How many typos the typed search is away from finding `text`, or null when it does not: the typed
 * letters read as a stretch of `text` from the start of one of its words ("spidreman" in "Spider-Man:
 * Homecoming"), or each typed word does somewhere, in any order. The typo budget is the typed
 * name's; numbers typed must be in `text`.
 */
export function typosToFind(typed: string, text: string): number | null {
  const q = fold(typed)
  const flatQ = squeeze(q)
  if (!flatQ) return null
  const t = fold(text)
  const tNumbers = new Set(numbersOf(t).split(' '))
  if (numbersOf(q) && !numbersOf(q).split(' ').every((n) => tNumbers.has(n))) return null
  const allowed = allowedTypos(flatQ.length)
  const { flat, starts } = wordStarts(t)
  let gap = typosFromWordStart(flatQ, flat, starts)
  const typedWords = q.split(' ')
  if (gap > allowed && typedWords.length > 1) {
    gap = typedWords.reduce((sum, word) => sum + typosFromWordStart(word, flat, starts), 0)
  }
  return gap <= allowed ? gap : null
}
