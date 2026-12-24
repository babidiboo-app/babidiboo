import type { Mark } from './types/media'

/**
 * Derived mark of a group (season, show, album, artist) from how many of its members carry the
 * one-time Downloaded flag (SPEC L147-150). `total` counts only members that can be downloaded:
 * aired episodes for a season/show, the track list for an album. An empty group has no mark.
 */
export function groupMark(have: number, total: number): Mark {
  if (total <= 0 || have <= 0) return 'none'
  return have >= total ? 'downloaded' : 'partly'
}
