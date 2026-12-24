import { describe, expect, it } from 'vitest'
import { PER_DOWNLOAD, bestPlan, decidePlan, downloadsOf, planScore, type Option, type Plan } from './plans'

/** A copy that could bring an episode; the copy itself is its key, so plans read as names. */
const opt = (key: string, score: number, askFirst = false): Option<string> => ({ key, score, askFirst, copy: key })
const options = (entries: Record<string, Option<string>[]>) => new Map(Object.entries(entries))
const copies = (plan: Plan<string> | null) => (plan ? Object.fromEntries([...plan].map(([e, o]) => [e, o.copy])) : null)

const season = ['1x1', '1x2', '1x3']

describe('planScore', () => {
  it('is the mean score over the episodes, less a little for each extra download', () => {
    const one: Plan<string> = new Map(season.map((e) => [e, opt('pack', 2)]))
    expect(planScore(one)).toBe(2)
    const three: Plan<string> = new Map(season.map((e) => [e, opt(e, 2)]))
    expect(planScore(three)).toBeCloseTo(2 - 2 * PER_DOWNLOAD)
    const mixed: Plan<string> = new Map([['1x1', opt('e1', 5)], ['1x2', opt('pack', 2)], ['1x3', opt('pack', 2)]])
    expect(planScore(mixed)).toBeCloseTo(3 - PER_DOWNLOAD)
  })
})

describe('bestPlan', () => {
  it('takes the season pack when it scores as well as the episodes: one download', () => {
    const plan = bestPlan(season, options({ '1x1': [opt('e1', 2), opt('pack', 2)], '1x2': [opt('e2', 2), opt('pack', 2)], '1x3': [opt('e3', 2), opt('pack', 2)] }))
    expect(copies(plan)).toEqual({ '1x1': 'pack', '1x2': 'pack', '1x3': 'pack' })
  })

  it('takes the mix when the pack scores clearly worse (too big, barely shared)', () => {
    const plan = bestPlan(season, options({ '1x1': [opt('e1', 3), opt('pack', 1)], '1x2': [opt('e2', 3), opt('pack', 1)], '1x3': [opt('e3', 3), opt('pack', 1)] }))
    expect(copies(plan)).toEqual({ '1x1': 'e1', '1x2': 'e2', '1x3': 'e3' })
    expect(downloadsOf(plan!, season)).toHaveLength(3)
  })

  it('mixes a pack and a better single episode, taking the pack once for the rest', () => {
    const plan = bestPlan(season, options({ '1x1': [opt('e1', 9), opt('pack', 2)], '1x2': [opt('pack', 2)], '1x3': [opt('pack', 2)] }))
    expect(downloadsOf(plan!, season)).toEqual([
      { copy: 'e1', episodes: ['1x1'] },
      { copy: 'pack', episodes: ['1x2', '1x3'] }
    ])
  })

  it('only counts a copy as a whole plan when it holds every wanted episode', () => {
    const plan = bestPlan(season, options({ '1x1': [opt('half', 5)], '1x2': [opt('half', 5)], '1x3': [opt('e3', 1)] }))
    expect(copies(plan)).toEqual({ '1x1': 'half', '1x2': 'half', '1x3': 'e3' })
  })

  it('brings what it can when an episode has no usable copy, and nothing at all when none has', () => {
    expect(copies(bestPlan(season, options({ '1x1': [opt('e1', 2)], '1x3': [opt('e3', 2)] })))).toEqual({ '1x1': 'e1', '1x3': 'e3' })
    expect(bestPlan(season, options({}))).toBeNull()
  })

  it('show: weighs a complete pack against each season decided on its own', () => {
    const wanted = ['1x1', '1x2', '2x1', '2x2']
    const groups = [['1x1', '1x2'], ['2x1', '2x2']]
    // Each season has a strong pack of its own; the complete pack is middling everywhere.
    const strongSeasons = options({
      '1x1': [opt('s1', 4), opt('all', 2)],
      '1x2': [opt('s1', 4), opt('all', 2)],
      '2x1': [opt('all', 2), opt('s2', 1.9)],
      '2x2': [opt('all', 2), opt('s2', 1.9)]
    })
    // the seasons put together: s1 for season 1 and the complete pack for season 2 (it beats s2 there)
    expect(downloadsOf(bestPlan(wanted, strongSeasons, groups)!, wanted).map((d) => d.copy)).toEqual(['s1', 'all'])
    // With seasons that score like the complete pack, the one download wins.
    const even = options({
      '1x1': [opt('s1', 2), opt('all', 2)],
      '1x2': [opt('s1', 2), opt('all', 2)],
      '2x1': [opt('s2', 2), opt('all', 2)],
      '2x2': [opt('s2', 2), opt('all', 2)]
    })
    expect(downloadsOf(bestPlan(wanted, even, groups)!, wanted).map((d) => d.copy)).toEqual(['all'])
  })

  it('show: a season decided on its own can take its pack where the plain mix would split it', () => {
    const wanted = ['1x1', '1x2', '2x1']
    const groups = [['1x1', '1x2'], ['2x1']]
    const plan = bestPlan(
      wanted,
      options({ '1x1': [opt('e1', 2.02), opt('s1', 2)], '1x2': [opt('e2', 2.02), opt('s1', 2)], '2x1': [opt('f1', 2)] }),
      groups
    )
    expect(downloadsOf(plan!, wanted).map((d) => d.copy)).toEqual(['s1', 'f1'])
  })
})

describe('decidePlan', () => {
  const withUnsure = options({ '1x1': [opt('pack', 3, true), opt('e1', 2)], '1x2': [opt('pack', 3, true), opt('e2', 2)], '1x3': [opt('pack', 3, true)] })

  it('asks once about the unsure copy of the plan it would take, naming what it would take instead', () => {
    const { plan, ask } = decidePlan(season, withUnsure, undefined)
    expect(downloadsOf(plan!, season).map((d) => d.copy)).toEqual(['pack'])
    expect(ask).toEqual({ unsure: 'pack', confirmed: 'e1', more: 0 })
  })

  it('"best" takes it; "confirmed" builds the plan from confirmed copies only', () => {
    expect(decidePlan(season, withUnsure, 'best')).toEqual({ plan: expect.any(Map), ask: null })
    expect(downloadsOf(decidePlan(season, withUnsure, 'best').plan!, season).map((d) => d.copy)).toEqual(['pack'])
    const { plan, ask } = decidePlan(season, withUnsure, 'confirmed')
    expect(ask).toBeNull()
    expect(copies(plan)).toEqual({ '1x1': 'e1', '1x2': 'e2' })
  })

  it('counts the other unsure downloads, and has no confirmed side when no confirmed copy brings that episode', () => {
    const ask = decidePlan(season, options({ '1x1': [opt('e1', 2)], '1x2': [opt('e2', 2, true)], '1x3': [opt('e3', 2, true)] }), undefined).ask
    expect(ask).toEqual({ unsure: 'e2', confirmed: null, more: 1 })
  })

  it('never asks when the plan holds no unsure copy', () => {
    expect(decidePlan(season, options({ '1x1': [opt('pack', 2)], '1x2': [opt('pack', 2)], '1x3': [opt('pack', 2)] }), undefined).ask).toBeNull()
  })
})
