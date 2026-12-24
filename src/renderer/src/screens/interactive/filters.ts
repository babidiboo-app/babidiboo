// The list's filter bar (SPEC › Interactive list — filters): which copies it hides. Ranking for the filters is main's job.
import type { ListWants, ReleaseRow } from '@shared/types'

export interface Filtered {
  /** The copies on screen, in the list's order. */
  shown: ReleaseRow[]
  /** How many copies the Quality filter hides. */
  byQuality: number
  /** Copies of the right quality that clearly lack a must-have language (hidden unless `showLacking`). */
  lacking: ReleaseRow[]
}

/**
 * A copy is hidden when a quality is picked and it is another one (or does not say), or when it clearly lacks a
 * must-have language, until the person asks to see those. A copy that says nothing about its language always stays:
 * it may well be the one (main never counts it as lacking).
 */
export function applyFilters(rows: readonly ReleaseRow[], wants: ListWants, showLacking: boolean): Filtered {
  const quality = rows.filter((r) => wants.resolution === null || r.resolution === wants.resolution)
  const lacking = quality.filter((r) => r.missingMust.length > 0)
  return { shown: showLacking ? quality : quality.filter((r) => r.missingMust.length === 0), byQuality: rows.length - quality.length, lacking }
}
