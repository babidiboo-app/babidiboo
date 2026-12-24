/** The tabs that search; each keeps its own search history. */
export const SEARCH_KINDS = ['movies', 'tv', 'music', 'books'] as const
export type SearchKind = (typeof SEARCH_KINDS)[number]

/** How many past searches each tab keeps; the oldest goes first. */
export const SEARCH_HISTORY_CAP = 50
