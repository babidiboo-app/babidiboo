import { describe, expect, it } from 'vitest'
import { movedRank, rankWithLossless } from './QualitySections'

describe('rankWithLossless', () => {
  it('removes FLAC when lossless is off', () => {
    expect(rankWithLossless(['flac', 'youtubeMusic', 'mp3_320'], false)).toEqual(['youtubeMusic', 'mp3_320'])
  })
  it('appends FLAC last when lossless is on, once', () => {
    expect(rankWithLossless(['youtubeMusic', 'mp3_320'], true)).toEqual(['youtubeMusic', 'mp3_320', 'flac'])
    expect(rankWithLossless(['flac', 'mp3_320'], true)).toEqual(['mp3_320', 'flac'])
  })
})

describe('movedRank', () => {
  it('swaps with the neighbour', () => {
    expect(movedRank(['a', 'b', 'c'] as never, 1, -1)).toEqual(['b', 'a', 'c'])
    expect(movedRank(['a', 'b', 'c'] as never, 1, 1)).toEqual(['a', 'c', 'b'])
  })
  it('leaves the list alone at either end, without sharing the array', () => {
    const rank = ['a', 'b'] as never
    expect(movedRank(rank, 0, -1)).toEqual(['a', 'b'])
    expect(movedRank(rank, 1, 1)).toEqual(['a', 'b'])
    expect(movedRank(rank, 0, -1)).not.toBe(rank)
  })
})
