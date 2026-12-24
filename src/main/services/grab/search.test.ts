import { describe, expect, it } from 'vitest'
import { countSites, newGather, type SiteState } from './search'

const count = (...entries: [string, SiteState][]) => countSites(new Map(entries))

describe('countSites', () => {
  it('counts the sites over and names the ones still out', () => {
    expect(count(['A', 'done'], ['B', 'searching'], ['C', 'done'], ['D', 'check'])).toEqual({ total: 4, done: 2, searching: ['B'], checks: ['D'] })
  })

  it('a site waiting for its check is not done, so the tally never reads N of N while one waits', () => {
    const c = count(['A', 'done'], ['B', 'check'])
    expect(c.done).toBeLessThan(c.total)
  })

  it('is N of N only when every site is over', () => {
    expect(count(['A', 'done'], ['B', 'done'])).toEqual({ total: 2, done: 2, searching: [], checks: [] })
  })

  it('counts nothing for a gather that has asked no site', () => {
    expect(countSites(newGather().sites)).toEqual({ total: 0, done: 0, searching: [], checks: [] })
  })
})
