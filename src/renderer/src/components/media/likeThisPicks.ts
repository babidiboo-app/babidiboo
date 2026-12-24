/** Cards a details page's "If you like this" shows. */
export const LIKE_THIS_LIMIT = 12

/**
 * TMDB's recommendations for a page, without the titles the page already shows (itself, the other
 * movies of its collection), first come first kept, at most `limit`.
 */
export function likeThisPicks<T extends { tmdbId: number }>(items: readonly T[], shown: Iterable<number>, limit = LIKE_THIS_LIMIT): T[] {
  const skip = new Set(shown)
  const kept: T[] = []
  for (const item of items) {
    if (kept.length >= limit) break
    if (skip.has(item.tmdbId)) continue
    skip.add(item.tmdbId)
    kept.push(item)
  }
  return kept
}
