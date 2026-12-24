// Auto for a season or a show weighs whole plans, not single copies (SPEC › TV Shows — what Auto grabs).
// Pure: what each wanted episode could come from goes in, scored; the plan to take comes out.
import type { AutoFormat } from './types'
import { decideUnsure } from './unsure'

/** One copy that could bring one wanted episode, with the score it earned in that episode's ranking. */
export interface Option<T> {
  /** The same copy has the same key under every episode it holds. */
  key: string
  score: number
  /** Its name states no video format: taking it needs the person's say (unsure.ts). */
  askFirst: boolean
  copy: T
}

/** Wanted episode → what it comes from. A wanted episode missing from it is not downloaded. */
export type Plan<T> = Map<string, Option<T>>

/** Each separate download after the first costs this much: equal copies are better taken in one go. */
export const PER_DOWNLOAD = 0.05

/**
 * The mean score over the episodes the plan brings, less PER_DOWNLOAD per extra download. Every plan `bestPlan`
 * weighs brings the same episodes (each one some usable copy holds), so only how well and in how many downloads count.
 */
export function planScore<T>(plan: Plan<T>): number {
  if (plan.size === 0) return 0
  const total = [...plan.values()].reduce((sum, o) => sum + o.score, 0)
  const downloads = new Set([...plan.values()].map((o) => o.key)).size
  return total / plan.size - PER_DOWNLOAD * (downloads - 1)
}

/**
 * The best plan for `wanted`, given what could bring each episode (`options`: usable copies only, best first as its
 * ranking ordered them). The plans weighed:
 * - every single copy that holds all the wanted episodes (a season pack, a bigger pack, a complete series);
 * - the mix: each episode from the copy its own ranking puts first, episodes that share a copy taken from it once;
 * - with `groups` (a show's seasons): each group decided on its own, put together.
 * The highest `planScore` wins; on a tie, the earlier one in that order. null when no copy brings any episode.
 */
export function bestPlan<T>(wanted: readonly string[], options: ReadonlyMap<string, readonly Option<T>[]>, groups?: readonly (readonly string[])[]): Plan<T> | null {
  const plans: Plan<T>[] = [...singleCopyPlans(wanted, options)]
  const mix: Plan<T> = new Map()
  for (const e of wanted) {
    const first = options.get(e)?.[0]
    if (first) mix.set(e, first)
  }
  if (mix.size === 0) return null
  plans.push(mix)
  if (groups && groups.length > 1) {
    const joined: Plan<T> = new Map()
    for (const group of groups) for (const [e, o] of bestPlan(group, options) ?? []) joined.set(e, o)
    plans.push(joined)
  }
  let best = plans[0]!
  let bestScore = planScore(best)
  for (const plan of plans.slice(1)) {
    const score = planScore(plan)
    if (score > bestScore) {
      best = plan
      bestScore = score
    }
  }
  return best
}

function singleCopyPlans<T>(wanted: readonly string[], options: ReadonlyMap<string, readonly Option<T>[]>): Plan<T>[] {
  const [first, ...rest] = wanted
  if (first === undefined) return []
  const out: Plan<T>[] = []
  for (const start of options.get(first) ?? []) {
    const plan: Plan<T> = new Map([[first, start]])
    for (const e of rest) {
      const same = options.get(e)?.find((o) => o.key === start.key)
      if (!same) break
      plan.set(e, same)
    }
    if (plan.size === wanted.length) out.push(plan)
  }
  return out
}

/** The plan's downloads: each copy once, with the wanted episodes it brings (in `wanted` order). */
export function downloadsOf<T>(plan: Plan<T>, wanted: readonly string[]): { copy: T; episodes: string[] }[] {
  const byKey = new Map<string, { copy: T; episodes: string[] }>()
  for (const e of wanted) {
    const o = plan.get(e)
    if (!o) continue
    const group = byKey.get(o.key)
    if (group) group.episodes.push(e)
    else byKey.set(o.key, { copy: o.copy, episodes: [e] })
  }
  return [...byKey.values()]
}

export interface PlanAsk<T> {
  /** One unsure copy of the plan Auto would take. */
  unsure: T
  /** What the plan built from confirmed copies only uses instead, for the same episode; null when there is none. */
  confirmed: T | null
  /** How many other unsure copies that plan holds. */
  more: number
}

/**
 * The plan Auto takes, following unsure.ts: the best plan, unsure copies allowed. When one of its copies is unsure
 * and there is no answer, the person is asked (`ask`; `plan` is what "the best" would queue). Answered "confirmed",
 * the best plan built from confirmed copies only (null when there is none).
 */
export function decidePlan<T>(
  wanted: readonly string[],
  options: ReadonlyMap<string, readonly Option<T>[]>,
  answer: AutoFormat | undefined,
  groups?: readonly (readonly string[])[]
): { plan: Plan<T> | null; ask: PlanAsk<T> | null } {
  const best = bestPlan(wanted, options, groups)
  if (!best) return { plan: null, ask: null }
  const unsure = downloadsOf(best, wanted).filter((d) => best.get(d.episodes[0]!)!.askFirst)
  const confirmedPlan = (): Plan<T> | null => {
    const sure = new Map([...options].map(([e, list]) => [e, list.filter((o) => !o.askFirst)]))
    return bestPlan(wanted, sure, groups)
  }
  const decision = decideUnsure({ bestIsUnsure: unsure.length > 0, answer, attended: true })
  if (decision === 'best') return { plan: best, ask: null }
  if (decision === 'confirmed') return { plan: confirmedPlan(), ask: null }
  const shown = unsure[0]!
  const safe = confirmedPlan()
  const instead = safe ? shown.episodes.map((e) => safe.get(e)).find((o) => o !== undefined) : undefined
  return { plan: best, ask: { unsure: shown.copy, confirmed: instead?.copy ?? null, more: unsure.length - 1 } }
}
