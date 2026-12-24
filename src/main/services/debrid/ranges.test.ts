import { describe, expect, it } from 'vitest'
import { addRange, chop, covered, gaps, parseRanges, type Range } from './ranges'

describe('ranges', () => {
  it('merges overlapping and touching ranges, keeping order', () => {
    let r: Range[] = []
    r = addRange(r, 10, 20)
    r = addRange(r, 30, 40)
    r = addRange(r, 20, 30)
    expect(r).toEqual([[10, 40]])
    r = addRange(r, 0, 5)
    r = addRange(r, 50, 60)
    r = addRange(r, 4, 12)
    expect(r).toEqual([[0, 40], [50, 60]])
  })

  it('ignores empty ranges', () => {
    expect(addRange([[0, 5]], 7, 7)).toEqual([[0, 5]])
  })

  it('finds what is missing inside the total only', () => {
    expect(gaps([], 10)).toEqual([[0, 10]])
    expect(gaps([[0, 4], [6, 8]], 10)).toEqual([[4, 6], [8, 10]])
    expect(gaps([[0, 10]], 10)).toEqual([])
    expect(gaps([[2, 99]], 10)).toEqual([[0, 2]])
  })

  it('counts covered bytes up to the total', () => {
    expect(covered([[0, 4], [6, 20]], 10)).toBe(8)
  })

  it('chops into pieces no larger than the size', () => {
    expect(chop([[0, 10], [20, 23]], 4)).toEqual([[0, 4], [4, 8], [8, 10], [20, 23]])
  })

  it('reads saved ranges, and treats anything malformed as nothing done', () => {
    expect(parseRanges('[[0,5],[5,9]]')).toEqual([[0, 9]])
    expect(parseRanges('not json')).toEqual([])
    expect(parseRanges('{"a":1}')).toEqual([])
    expect(parseRanges('[[5,2]]')).toEqual([])
    expect(parseRanges('[[0,1,2]]')).toEqual([])
    expect(parseRanges('[[-1,3]]')).toEqual([])
  })
})
