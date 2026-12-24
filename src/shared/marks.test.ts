import { describe, expect, it } from 'vitest'
import { groupMark } from './marks'

describe('groupMark', () => {
  it('is Downloaded when every member is (The Bear S2: 10 of 10)', () => {
    expect(groupMark(10, 10)).toBe('downloaded')
  })

  it('is Partly downloaded with at least one but not all (The Bear S3: 6 of 10)', () => {
    expect(groupMark(6, 10)).toBe('partly')
    expect(groupMark(1, 10)).toBe('partly')
  })

  it('has no mark when nothing is downloaded', () => {
    expect(groupMark(0, 10)).toBe('none')
  })

  it('has no mark for a group with nothing aired yet, even with stale counts', () => {
    expect(groupMark(0, 0)).toBe('none')
    expect(groupMark(2, 0)).toBe('none')
  })
})
