import { describe, expect, it } from 'vitest'
import { defaultSettings } from '@shared/types'
import { applyPatch } from './patch'

const base = defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' })

describe('applyPatch', () => {
  it('merges objects deeply and leaves siblings alone', () => {
    const next = applyPatch(base, { quality: { video: { resolution: { tv: '720p' } } } })
    expect(next.quality.video.resolution).toEqual({ movies: '1080p', tv: '720p' })
    expect(next.quality.music).toEqual(base.quality.music)
  })
  it('replaces arrays instead of merging them', () => {
    expect(applyPatch(base, { quality: { music: { rank: ['mp3_320'] } } }).quality.music.rank).toEqual(['mp3_320'])
  })
  it('does not change the original and ignores undefined values', () => {
    const next = applyPatch(base, { language: undefined, startAtLogin: true })
    expect(next.language).toBe(base.language)
    expect(base.startAtLogin).toBe(false)
  })
})
