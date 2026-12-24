import { describe, expect, it } from 'vitest'
import { mergeRecommendations } from './recommend'

const ids = (items: { id: number }[]) => items.map((i) => i.id)
const list = (...n: number[]) => n.map((id) => ({ id }))

describe('mergeRecommendations', () => {
  it('puts a title several seeds recommend first, then the newer seed, then TMDB order', () => {
    const merged = mergeRecommendations([list(1, 2, 3), list(4, 3, 5)], new Set())
    expect(ids(merged)).toEqual([3, 1, 2, 4, 5])
  })

  it('leaves out the seeds and what was downloaded, and lists each title once', () => {
    const merged = mergeRecommendations([list(1, 2, 2, 9), list(9, 7, 1)], new Set([2, 7]))
    expect(ids(merged)).toEqual([1, 9])
  })

  it('a title repeated inside one list counts as one seed', () => {
    expect(ids(mergeRecommendations([list(5, 5, 6), list(6)], new Set()))).toEqual([6, 5])
  })

  it('stops at the limit', () => {
    expect(ids(mergeRecommendations([list(1, 2, 3, 4)], new Set(), 2))).toEqual([1, 2])
  })
})
