import { describe, expect, it } from 'vitest'
import type { Resolution } from '@shared/types'
import { parseTitle } from './parse'
import { guessCodec, guessMusic } from './guess'

const GB = 1_000_000_000

function guess(name: string, gb: number | null, minutes: number | null, resolution: Resolution | undefined = '1080p') {
  return guessCodec({ parsed: parseTitle(name), rawName: name, resolution, perEpisodeBytes: gb === null ? null : gb * GB, runtimeMinutes: minutes })
}

describe('guessing the format of music from its size and length', () => {
  const at = (kbps: number, name = 'Linkin Park - Meteora (2003)') => guessMusic({ parsed: parseTitle(name), sizeBytes: (kbps * 1000 * 2400) / 8, seconds: 2400 })

  it.each([
    [128, null],
    [192, 'lossy'],
    [245, 'lossy'],
    [256, 'lossy'],
    [320, 'mp3_320'],
    [345, 'mp3_320'],
    [400, null],
    [600, 'flac'],
    [1000, 'flac'],
    [1411, null]
  ])('%i kbps: %s', (kbps, format) => {
    expect(at(kbps)).toBe(format)
  })

  it('says nothing when the name states a format or a picture', () => {
    expect(at(320, 'Linkin Park - Meteora (2003) [FLAC]')).toBeNull()
    expect(at(320, 'Linkin Park - Numb 1080p')).toBeNull()
  })
})

describe('guessing the format of a copy whose name states none', () => {
  it('2 h film at 1080p, 1.5 GB: HEVC, sure', () => {
    expect(guess('Film.2020.1080p.WEB-DL-GRP', 1.5, 120)).toEqual({ codec: 'hevc', confidence: 'high' })
  })
  it('2 h film at 1080p, 2.3 GB: HEVC, less sure', () => {
    expect(guess('Film.2020.1080p.WEB-DL-GRP', 2.3, 120)).toEqual({ codec: 'hevc', confidence: 'medium' })
  })
  it('2 h film at 1080p, 6 GB: H.264, sure', () => {
    expect(guess('Film.2020.1080p.WEB-DL-GRP', 6, 120)).toEqual({ codec: 'h264', confidence: 'high' })
  })
  it('2 h film at 1080p, 4.5 GB: H.264, less sure', () => {
    expect(guess('Film.2020.1080p.WEB-DL-GRP', 4.5, 120)).toEqual({ codec: 'h264', confidence: 'medium' })
  })
  it('in between (3 GB for 2 h) says nothing', () => {
    expect(guess('Film.2020.1080p.WEB-DL-GRP', 3, 120)).toBeNull()
  })
  it('scales with the resolution: 2 GB for a 2 h 4K film is HEVC, 600 MB for a 720p one too, 2 GB at 720p is H.264', () => {
    expect(guess('Film.2020.2160p.WEB-DL-GRP', 6, 120, '2160p')?.codec).toBe('hevc')
    expect(guess('Film.2020.720p.WEB-DL-GRP', 0.6, 120, '720p')?.codec).toBe('hevc')
    expect(guess('Film.2020.720p.WEB-DL-GRP', 2, 120, '720p')?.codec).toBe('h264')
  })
  it('a TV episode is measured against its own runtime', () => {
    expect(guess('Show.S01E01.1080p.WEB-DL-GRP', 0.3, 45)?.codec).toBe('hevc')
    expect(guess('Show.S01E01.1080p.WEB-DL-GRP', 2.2, 45)?.codec).toBe('h264')
  })
  it('never guesses when the name states a format', () => {
    expect(guess('Film.2020.1080p.WEB-DL.x264-GRP', 1.5, 120)).toBeNull()
    expect(guess('Film.2020.1080p.WEB-DL.x265-GRP', 6, 120)).toBeNull()
  })
  it('never guesses without a size or a runtime, except from a hint', () => {
    expect(guess('Film.2020.1080p.WEB-DL-GRP', null, 120)).toBeNull()
    expect(guess('Film.2020.1080p.WEB-DL-GRP', 1.5, null)).toBeNull()
    expect(guess('Film.2020.1080p.WEB-DL.10bit-GRP', null, 120)).toEqual({ codec: 'hevc', confidence: 'medium' })
  })
  it('a hint (10-bit, HDR, a group of HEVC releases) reaches into the in-between band and settles a doubtful small copy', () => {
    expect(guess('Film.2020.1080p.WEB-DL.10bit-GRP', 3, 120)).toEqual({ codec: 'hevc', confidence: 'medium' })
    expect(guess('Film.2020.1080p.WEB-DL.10bit-GRP', 3.6, 120)).toBeNull()
    expect(guess('Film.2020.1080p.WEB-DL.10bit-GRP', 2.3, 120)).toEqual({ codec: 'hevc', confidence: 'high' })
    expect(guess('Film.2020.1080p.WEB-DL.HDR-GRP', 3.3, 120)).toEqual({ codec: 'hevc', confidence: 'medium' })
  })
  it('a hint against a very large size: they disagree, so no guess', () => {
    expect(guess('Film.2020.1080p.WEB-DL.10bit-GRP', 8, 120)).toBeNull()
  })
})
