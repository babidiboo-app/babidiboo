// The versions of a film or an episode Auto found (SPEC › Quality for Auto › When several versions exist).
import { FILM_VERSIONS, type GrabFormat, type VersionFound } from '@shared/types'
import { releaseKey } from './search'
import type { Candidate } from './types'

/**
 * The versions among the copies Auto may take (`ok`), in FILM_VERSIONS order: how many copies of each, and the
 * best quality among them (the most pips; on a tie, the better-ranked copy, as `candidates` come best first).
 * With `format` 'confirmed' in force Auto never takes a copy that does not state its format, so those do not count.
 * A copy listed more than once (a pack weighed for several episodes) counts once. Fewer than two = nothing to ask.
 */
export function versionsOf(candidates: readonly Pick<Candidate, 'row' | 'raw' | 'ok' | 'askFirst'>[], format: GrabFormat | undefined): VersionFound[] {
  const seen = new Set<string>()
  const found = new Map<VersionFound['version'], { copies: number; best: Pick<Candidate, 'row'> }>()
  for (const c of candidates) {
    if (!c.ok || c.row.version === null || (format === 'confirmed' && c.askFirst)) continue
    const key = c.raw ? releaseKey(c.raw) : c.row.id
    if (seen.has(key)) continue
    seen.add(key)
    const group = found.get(c.row.version)
    if (!group) found.set(c.row.version, { copies: 1, best: c })
    else {
      group.copies++
      if (c.row.qualityPips > group.best.row.qualityPips) group.best = c
    }
  }
  return FILM_VERSIONS.flatMap((version) => {
    const group = found.get(version)
    return group ? [{ version, copies: group.copies, quality: group.best.row.qualityLabel }] : []
  })
}
