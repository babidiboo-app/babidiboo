import { describe, expect, it } from 'vitest'
import { DEFAULT_MUSIC_RANK, musicLosslessAllowed, musicRankInEffect } from './settings'

describe('musicLosslessAllowed', () => {
  it('Customize respects the flag', () => {
    expect(musicLosslessAllowed({ mode: 'custom', allowLossless: true })).toBe(true)
    expect(musicLosslessAllowed({ mode: 'custom', allowLossless: false })).toBe(false)
  })

  it('Use defaults is never lossless, even with the stored flag true', () => {
    expect(musicLosslessAllowed({ mode: 'default', allowLossless: true })).toBe(false)
    expect(musicLosslessAllowed({ mode: 'default', allowLossless: false })).toBe(false)
  })
})

describe('musicRankInEffect', () => {
  it('Customize uses the stored order', () => {
    expect(musicRankInEffect({ mode: 'custom', first: 'youtube', rank: ['mp3_320', 'youtubeMusic'] })).toEqual(['mp3_320', 'youtubeMusic'])
  })

  it('Use defaults ignores it and follows which way goes first', () => {
    expect(musicRankInEffect({ mode: 'default', first: 'torrent', rank: ['youtubeMusic'] })).toEqual(['mp3_320', 'youtubeMusic'])
    expect(musicRankInEffect({ mode: 'default', first: 'youtube', rank: ['mp3_320'] })).toEqual(DEFAULT_MUSIC_RANK.youtube)
  })

  it('Customize ignores which way Use defaults puts first', () => {
    expect(musicRankInEffect({ mode: 'custom', first: 'torrent', rank: ['youtubeMusic', 'mp3_320'] })).toEqual(['youtubeMusic', 'mp3_320'])
  })
})
