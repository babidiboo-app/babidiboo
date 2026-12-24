import { describe, expect, it } from 'vitest'
import { targetKey } from '@shared/downloadTargets'
import type { DownloadRow, GrabTarget } from '@shared/types'
import { activeCount, activityOf } from './DownloadActivity'

const movie: GrabTarget = { kind: 'movie', tmdbId: 7 }
const row = (over: Partial<DownloadRow>): DownloadRow => ({
  id: 1, title: 'x', media: 'movie', artwork: null, state: 'downloading', progress: 0.3, stage: 'downloading', speed: null, eta: null, giveUpAt: null, nextCopy: false,
  target: movie, items: [], service: null, failure: null, destPath: null, createdAt: '', finishedAt: null, extraLanguages: null, languages: null, brokenCopy: false, pictureFix: null, loginAsked: false, ...over
})
const none = new Map<string, GrabTarget>()

describe('activityOf', () => {
  it('nothing going on: idle', () => {
    expect(activityOf(movie, null, none).kind).toBe('idle')
    expect(activityOf(movie, [row({ target: { kind: 'movie', tmdbId: 8 } })], none).kind).toBe('idle')
  })
  it('a button pressed and not yet answered: pending, also for what it contains', () => {
    const pending = new Map([[targetKey({ kind: 'show', tmdbId: 3 }), { kind: 'show', tmdbId: 3 } as GrabTarget]])
    expect(activityOf({ kind: 'season', tmdbId: 3, season: 1 }, [], pending).kind).toBe('pending')
    expect(activityOf({ kind: 'season', tmdbId: 4, season: 1 }, [], pending).kind).toBe('idle')
  })
  it('a live row replaces the buttons; the most active one is shown', () => {
    const a = activityOf(movie, [row({ id: 1, state: 'waiting', stage: null }), row({ id: 2 })], none)
    expect(a.kind === 'live' && a.row.id).toBe(2)
  })
  it('done: back to idle, the Downloaded mark says the rest', () => {
    expect(activityOf(movie, [row({ state: 'done', stage: null, progress: 1 })], none).kind).toBe('idle')
  })
  it('failed shows its row only while it is the newest', () => {
    const failed = row({ id: 1, state: 'failed', stage: null, failure: 'diskFull' })
    expect(activityOf(movie, [failed], none).kind).toBe('failed')
    expect(activityOf(movie, [failed, row({ id: 2, state: 'done', stage: null })], none).kind).toBe('idle')
  })
  it('a finer row answers for a coarser button through what it holds', () => {
    const r = row({ target: { kind: 'season', tmdbId: 3, season: 1 }, items: [{ kind: 'episode', tmdbId: 3, season: 1, episode: 2 }] })
    expect(activityOf({ kind: 'episode', tmdbId: 3, season: 1, episode: 2 }, [r], none).kind).toBe('live')
    expect(activityOf({ kind: 'season', tmdbId: 3, season: 1 }, [r], none).kind).toBe('live')
    expect(activityOf({ kind: 'season', tmdbId: 3, season: 2 }, [r], none).kind).toBe('idle')
  })
})

describe('activityOf while main reports what Auto is doing', () => {
  const show = { kind: 'show', tmdbId: 3 } as GrabTarget
  const pending = new Map([[targetKey(show), show]])
  it('carries what main last said about the pressed target, and nothing before it says anything', () => {
    expect(activityOf(show, [], pending)).toEqual({ kind: 'pending', progress: null })
    const waiting = { phase: 'waiting' as const, total: 3, done: 2, searching: [], checks: ['1337x'], pickAt: 1_030_000 }
    const said = new Map([[targetKey(show), waiting]])
    expect(activityOf(show, [], pending, said)).toEqual({ kind: 'pending', progress: waiting })
  })
})

describe('activeCount', () => {
  it('leaves out a row waiting on the broken-copy question: it waits for the person, like a pause', () => {
    expect(activeCount([row({ id: 1 }), row({ id: 2, state: 'waiting', stage: null }), row({ id: 3, brokenCopy: true })])).toBe(2)
  })
})
