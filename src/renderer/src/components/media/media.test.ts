import { describe, expect, it } from 'vitest'
import { formatDate, formatSize, languageName } from './format'
import { interactiveParams, parseTarget } from './grabTarget'
import { likeThisPicks } from './likeThisPicks'
import type { GrabTarget } from '@shared/types'

describe('parseTarget', () => {
  const targets: GrabTarget[] = [
    { kind: 'movie', tmdbId: 5 },
    { kind: 'show', tmdbId: 5 },
    { kind: 'season', tmdbId: 5, season: 2 },
    { kind: 'episode', tmdbId: 5, season: 2, episode: 9 },
    { kind: 'song', recordingId: 'r', albumId: 'a' },
    { kind: 'album', albumId: 'a' }
  ]

  it('round-trips every kind through nav params', () => {
    for (const target of targets) expect(parseTarget(interactiveParams(target).target)).toEqual(target)
  })

  it('refuses anything malformed rather than guessing', () => {
    for (const bad of [
      undefined, 3, '', 'not json', 'null', '[]', '{"kind":"movie"}', '{"kind":"movie","tmdbId":0}', '{"kind":"movie","tmdbId":1.5}',
      '{"kind":"season","tmdbId":1}', '{"kind":"episode","tmdbId":1,"season":1}', '{"kind":"song","recordingId":"r"}',
      '{"kind":"album","albumId":""}', '{"kind":"other"}'
    ]) {
      expect(parseTarget(bad), String(bad)).toBeNull()
    }
  })

  it('carries the title and origin only when given', () => {
    expect(interactiveParams(targets[0]!)).toEqual({ target: JSON.stringify(targets[0]) })
    expect(interactiveParams(targets[0]!, { title: 'Dune', from: 'movie' })).toMatchObject({ title: 'Dune', from: 'movie' })
  })
})

describe('formatSize', () => {
  it('uses gigabytes with one decimal from 1 GB up, whole megabytes below', () => {
    expect(formatSize(6_200_000_000, 'en')).toBe('6.2 GB')
    expect(formatSize(1_000_000_000, 'en')).toBe('1 GB')
    expect(formatSize(999_000_000, 'en')).toBe('999 MB')
    expect(formatSize(88_400_000, 'en')).toBe('88 MB')
  })

  it('never shows 0 MB for a tiny file, and follows the language', () => {
    expect(formatSize(10, 'en')).toBe('1 MB')
    expect(formatSize(6_200_000_000, 'fr')).toMatch(/^6,2\s?Go$/)
  })
})

describe('formatDate and languageName', () => {
  it('formats a calendar date without sliding a day in any time zone', () => {
    expect(formatDate('2026-12-15', 'en')).toBe('15 December 2026')
    expect(formatDate('2026-01-01', 'fr')).toBe('1 janvier 2026')
  })

  it('leaves an unreadable date as it came', () => {
    expect(formatDate('soon', 'en')).toBe('soon')
  })

  it('names languages in the app language, capitalised', () => {
    expect(languageName('fr', 'en')).toBe('French')
    expect(languageName('en', 'fr')).toBe('Anglais')
  })
})

describe('likeThisPicks', () => {
  const hits = (...ids: number[]) => ids.map((tmdbId) => ({ tmdbId }))

  it('leaves out what the page already shows and repeats, keeping TMDB’s order', () => {
    expect(likeThisPicks(hits(5, 1, 7, 2, 7, 9), [1, 2]).map((h) => h.tmdbId)).toEqual([5, 7, 9])
  })

  it('stops at the limit after leaving those out', () => {
    expect(likeThisPicks(hits(1, 2, 3, 4, 5), [1], 3).map((h) => h.tmdbId)).toEqual([2, 3, 4])
    expect(likeThisPicks(hits(...Array.from({ length: 20 }, (_, i) => i + 1)), []).length).toBe(12)
  })
})
