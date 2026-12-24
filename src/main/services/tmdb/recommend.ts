// "Recommended for you" on the Movies and TV tabs (SPEC "Before any search"): TMDB's recommendations for
// each of the user's latest downloads, merged into one list.

/** Latest distinct downloads asked about. */
export const SEED_LIMIT = 8
/** Cards shown. */
export const RECOMMENDED_LIMIT = 20

/**
 * One list from TMDB's recommendations per seed, newest seed first. A title several seeds recommend comes
 * first; then the one recommended for the newer seed; then TMDB's own order. Titles in `skip` (the seeds,
 * everything already downloaded) are left out, and each title appears once.
 */
export function mergeRecommendations<T extends { id: number }>(lists: readonly (readonly T[])[], skip: ReadonlySet<number>, limit = RECOMMENDED_LIMIT): T[] {
  const tally = new Map<number, { item: T; seeds: number; seed: number; position: number }>()
  lists.forEach((list, seed) => {
    const counted = new Set<number>()
    list.forEach((item, position) => {
      if (skip.has(item.id) || counted.has(item.id)) return
      counted.add(item.id)
      const known = tally.get(item.id)
      if (known) known.seeds++
      else tally.set(item.id, { item, seeds: 1, seed, position })
    })
  })
  return [...tally.values()]
    .sort((a, b) => b.seeds - a.seeds || a.seed - b.seed || a.position - b.position)
    .slice(0, limit)
    .map((t) => t.item)
}
