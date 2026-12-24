// Orders TMDB search answers so the titles people mean come first: how well a title fits the words
// typed, then how many people rated it. TMDB's own order puts documentaries and home videos of the
// same name among (or above) the famous films. Also finds, in the bundled title list, the titles a
// mistyped search meant, since TMDB's search forgives no typo. Pure.
import { allowedTypos, fold, typoGap, typosToFind } from '@shared/fuzzy'

interface Word {
  text: string
  /** "d" of "d'une", "l" of "l'été": the glue before an apostrophe, not a word of its own. */
  elision: boolean
}

/** Lowercase letters and digits only, accents folded: "Amélie" → amelie, "Spider-Man" → spider, man. */
function words(text: string): Word[] {
  const plain = text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
  return [...plain.matchAll(/[a-z0-9]+/g)].map((m) => ({
    text: m[0],
    elision: m[0].length <= 2 && /['\u2019]/.test(plain[m.index + m[0].length] ?? '')
  }))
}

/**
 * How well one of the titles fits the words typed, best first (SPEC "Search and name matching"):
 * 0 = the same letters ("spiderman" for "Spider-Man"). 1 = the typed letters run through the title
 * starting at the beginning of one of its words, whatever the spacing ("spiderman" in "Spider-Man:
 * Homecoming", "seigneur" in "Le Seigneur des anneaux"); a match may not begin on the elided glue of
 * "d'une" or "l'été", or "dune" would find every "d'une". 2 = every typed word starts a title word,
 * or the letters sit inside a word. 3, 4 = off by one or two typos ("spidreman"). 5 = no resemblance
 * (TMDB matched a translation or the overview).
 */
export function titleFit(query: string, titles: readonly (string | undefined)[]): number {
  const typed = words(query)
  const squeezed = typed.map((w) => w.text).join('')
  if (!squeezed) return 5
  const typedApostrophe = /['\u2019]/.test(query)
  let best = 5
  for (const title of titles) {
    if (!title) continue
    const parts = words(title)
    const joined = parts.map((w) => w.text).join('')
    if (joined === squeezed) return 0
    const starts = new Set<number>()
    let at = 0
    for (const part of parts) {
      if (!part.elision || typedApostrophe) starts.add(at)
      at += part.text.length
    }
    for (let i = joined.indexOf(squeezed); i !== -1; i = joined.indexOf(squeezed, i + 1)) {
      best = Math.min(best, starts.has(i) ? 1 : 2)
    }
    if (typed.every((t) => parts.some((p) => p.text.startsWith(t.text)))) best = Math.min(best, 2)
  }
  if (best < 5) return best
  for (const title of titles) {
    const gap = title ? typosToFind(query, title) : null
    if (gap !== null) best = Math.min(best, 2 + gap)
  }
  return best
}

/**
 * The query without its words of 1–3 letters ("pride and prejudice" → "pride prejudice"), or null when
 * that changes nothing worth a second search: fewer than two words, no short word, or no longer word.
 * TMDB misses some titles when the joining word typed is not the one in the title ("and" for "&"),
 * in any language; dropping such words finds them.
 */
export function withoutShortWords(query: string): string | null {
  const typed = query.split(/\s+/).filter(Boolean)
  const long = typed.filter((w) => (w.match(/[\p{L}\p{N}]/gu)?.length ?? 0) > 3)
  return typed.length >= 2 && long.length > 0 && long.length < typed.length ? long.join(' ') : null
}

interface TitleIndex {
  folded: string[]
  /** Folded with the spaces taken out. */
  flats: string[]
  /** For each pair of neighbouring letters (see `pairOf`), the titles holding it, in list order. */
  holders: Map<number, number[]>
}

/** The letters at `i` and `i + 1` as one number. */
function pairOf(text: string, i: number): number {
  return text.charCodeAt(i) * 65536 + text.charCodeAt(i + 1)
}

/** Each title list's index, worked out once. */
const indexes = new WeakMap<readonly string[], TitleIndex>()

function indexOf(list: readonly string[]): TitleIndex {
  let index = indexes.get(list)
  if (index) return index
  index = { folded: [], flats: [], holders: new Map() }
  for (const [at, title] of list.entries()) {
    const folded = fold(title)
    const flat = folded.replaceAll(' ', '')
    index.folded.push(folded)
    index.flats.push(flat)
    for (let i = 0; i < flat.length - 1; i++) {
      const holders = index.holders.get(pairOf(flat, i))
      if (!holders) index.holders.set(pairOf(flat, i), [at])
      else if (holders.at(-1) !== at) holders.push(at)
    }
  }
  indexes.set(list, index)
  return index
}

/**
 * The names, out of `list` (most wanted first), the typed search finds only by forgiving a typo and
 * that none of `known` already is, best fit first, at most `limit`: what TMDB's search, which
 * forgives none, should have been asked for "Spidreman" or "Interstelar". A name is the shortest run
 * of whole title words that is the typed name ("Spider-Man" out of "Spider-Man: No Way Home"), so
 * one question to TMDB brings every film of that name; the whole title when no run is. None when a
 * title holds the letters typed as they are: the search is then no typo ("star wars").
 */
export function typoNeighbours(query: string, list: readonly string[], known: readonly (string | undefined)[], limit: number): string[] {
  const typed = fold(query).split(' ').filter(Boolean)
  const squeezed = typed.join('')
  const allowed = allowedTypos(squeezed.length)
  if (allowed === 0) return []
  const { folded, flats, holders } = indexOf(list)
  // A typo spoils at most three pairs of neighbouring typed letters, so a title holding fewer of
  // them than that allows cannot be found: a cheap test before counting typos.
  const pairs = new Set(typed.flatMap((word) => Array.from({ length: word.length - 1 }, (_, i) => pairOf(word, i))))
  const needed = Math.max(1, pairs.size - 3 * allowed)
  const shared = new Uint16Array(list.length)
  for (const pair of pairs) for (const at of holders.get(pair) ?? []) shared[at]!++
  const candidates: number[] = []
  for (const [at, count] of shared.entries()) {
    if (count === pairs.size && flats[at]!.includes(squeezed)) return []
    if (count >= needed) candidates.push(at)
  }
  // The list is most wanted first, so the first names off by one typo are the best there are.
  const byGap: string[][] = Array.from({ length: allowed + 1 }, () => [])
  const taken = new Set(known.flatMap((title) => (title ? [fold(title).replaceAll(' ', '')] : [])))
  for (const index of candidates) {
    const gap = typosToFind(query, folded[index]!)
    if (!gap) continue
    const name = nameIn(list[index]!, query)
    const flat = fold(name).replaceAll(' ', '')
    if (taken.has(flat)) continue
    taken.add(flat)
    byGap[gap]!.push(name)
    if (byGap[1]!.length === limit) break
  }
  return byGap.flat().slice(0, limit)
}

/** The shortest run of whole words of `title` that is the typed name, fewest typos first; else the title. */
function nameIn(title: string, query: string): string {
  const parts = title.split(/\s+/).filter(Boolean)
  let best: { run: string; gap: number } | null = null
  for (let from = 0; from < parts.length; from++) {
    for (let to = from + 1; to <= parts.length; to++) {
      const run = parts.slice(from, to).join(' ')
      const gap = typoGap(run, query)
      if (gap !== null && (!best || gap < best.gap || (gap === best.gap && run.length < best.run.length))) best = { run, gap }
    }
  }
  return best ? best.run.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '') : title
}

export interface Rankable {
  /** Every name TMDB gives the result (app-language and original). */
  titles: (string | undefined)[]
  votes: number | undefined
}

/** Best fit first, then the most voted; equal results keep TMDB's order. */
export function rankResults<T>(results: readonly T[], query: string, view: (result: T) => Rankable): T[] {
  return results
    .map((result, index) => {
      const { titles, votes } = view(result)
      return { result, index, fit: titleFit(query, titles), votes: votes ?? 0 }
    })
    .sort((a, b) => a.fit - b.fit || b.votes - a.votes || a.index - b.index)
    .map((r) => r.result)
}
