import { describe, expect, it } from 'vitest'
import { answers, covers, targetKey } from './downloadTargets'
import type { GrabTarget } from './types'

const show: GrabTarget = { kind: 'show', tmdbId: 10 }
const season: GrabTarget = { kind: 'season', tmdbId: 10, season: 3 }
const episode: GrabTarget = { kind: 'episode', tmdbId: 10, season: 3, episode: 2 }

describe('covers', () => {
  it('a target covers itself', () => {
    for (const t of [show, season, episode]) expect(covers(t, t)).toBe(true)
  })
  it('a show covers its seasons and episodes, a season covers its episodes, never upwards', () => {
    expect(covers(show, season)).toBe(true)
    expect(covers(show, episode)).toBe(true)
    expect(covers(season, episode)).toBe(true)
    expect(covers(episode, season)).toBe(false)
    expect(covers(season, show)).toBe(false)
    expect(covers(season, { ...episode, season: 4 })).toBe(false)
    expect(covers(show, { kind: 'show', tmdbId: 11 })).toBe(false)
  })
  it('a song is the same song on whichever album it was asked for', () => {
    expect(covers({ kind: 'song', recordingId: 'r', albumId: 'a' }, { kind: 'song', recordingId: 'r', albumId: 'b' })).toBe(true)
    expect(covers({ kind: 'song', recordingId: 'r', albumId: 'a' }, { kind: 'song', recordingId: 'x', albumId: 'a' })).toBe(false)
  })
  it('a book to read and the same book to listen to are two downloads', () => {
    const text: GrabTarget = { kind: 'book', bookId: 'ol:1', language: 'en' }
    const audio: GrabTarget = { ...text, audio: true }
    expect(targetKey(text)).not.toBe(targetKey(audio))
    expect([covers(text, audio), covers(audio, text), covers(audio, audio)]).toEqual([false, false, true])
  })
  it('keys never collide across kinds', () => {
    expect(new Set([show, season, episode, { kind: 'movie', tmdbId: 10 } as GrabTarget].map(targetKey)).size).toBe(4)
  })
})

describe('answers', () => {
  it('a row answers by what was asked, or by the files it holds', () => {
    expect(answers({ target: show, items: [] }, season)).toBe(true)
    expect(answers({ target: episode, items: [] }, season)).toBe(false)
    expect(answers({ target: { kind: 'movie', tmdbId: 1 }, items: [{ kind: 'movie', tmdbId: 1 }] }, { kind: 'movie', tmdbId: 1 })).toBe(true)
    expect(answers({ target: season, items: [{ kind: 'episode', tmdbId: 10, season: 3, episode: 2 }] }, episode)).toBe(true)
    expect(answers({ target: { kind: 'album', albumId: 'a' }, items: [{ kind: 'song', recordingId: 'r' }] }, { kind: 'song', recordingId: 'r', albumId: 'a' })).toBe(true)
  })
})
