import { describe, expect, it } from 'vitest'
import type { GrabTarget, ReleaseList } from '@shared/types'
import { targetKey } from '@shared/downloadTargets'
import { createListCache, LIST_TTL_MS } from './cache'

const list = (target: GrabTarget): ReleaseList => ({ target, title: 't', rows: [], bestId: null, waiting: [], sites: [], filters: null })
const value = (target: GrabTarget) => ({ list: list(target), requests: new Map(), rejoin: () => Promise.reject(new Error('unused')), rerank: () => Promise.reject(new Error('unused')) })
const movie = (n: number): GrabTarget => ({ kind: 'movie', tmdbId: n })

describe('list cache', () => {
  it('keeps a list for 30 minutes, then forgets it', () => {
    let now = 0
    const c = createListCache(() => now)
    c.put(movie(1), value(movie(1)))
    now = LIST_TTL_MS
    expect(c.get(movie(1))).not.toBeNull()
    now = LIST_TTL_MS + 1
    expect(c.get(movie(1))).toBeNull()
  })

  it('tells targets apart by every field', () => {
    const keys = [
      targetKey({ kind: 'movie', tmdbId: 1 }),
      targetKey({ kind: 'show', tmdbId: 1 }),
      targetKey({ kind: 'season', tmdbId: 1, season: 1 }),
      targetKey({ kind: 'season', tmdbId: 1, season: 2 }),
      targetKey({ kind: 'episode', tmdbId: 1, season: 1, episode: 1 }),
      targetKey({ kind: 'episode', tmdbId: 1, season: 1, episode: 2 }),
      targetKey({ kind: 'song', recordingId: 'a', albumId: 'b' }),
      targetKey({ kind: 'song', recordingId: 'a', albumId: 'c' }),
      targetKey({ kind: 'album', albumId: 'b' })
    ]
    expect(new Set(keys).size).toBe(keys.length)
  })

  it('a newer list for the same target replaces the older and restarts its 30 minutes', () => {
    let now = 0
    const c = createListCache(() => now)
    c.put(movie(1), value(movie(1)))
    now = LIST_TTL_MS - 1
    const second = value(movie(1))
    c.put(movie(1), second)
    now = LIST_TTL_MS + 100
    expect(c.get(movie(1))?.list).toBe(second.list)
  })

  it('never grows without bound, dropping the oldest first', () => {
    let now = 0
    const c = createListCache(() => now++)
    for (let i = 0; i < 150; i++) c.put(movie(i), value(movie(i)))
    expect(c.get(movie(0))).toBeNull()
    expect(c.get(movie(149))).not.toBeNull()
    expect(c.get(movie(50))).not.toBeNull()
  })
})
