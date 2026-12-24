import { describe, expect, it } from 'vitest'
import { openDatabase } from '../../db/database'
import { CACHE_TTL_MS, createHttpCache } from './cache'

const body = (s: string) => new TextEncoder().encode(s)
const HOUR = 3600 * 1000

function setup() {
  let t = 1_000_000
  const db = openDatabase(':memory:')
  const cache = createHttpCache(() => db, () => t)
  return { cache, db, advance: (ms: number) => (t += ms) }
}

describe('http cache', () => {
  it('returns what was stored, with status, type and bytes intact', () => {
    const { cache } = setup()
    cache.put('k', { status: 200, type: 'application/json', body: body('{"a":1}') })
    const hit = cache.get('k')!
    expect(hit.status).toBe(200)
    expect(hit.type).toBe('application/json')
    expect(new TextDecoder().decode(hit.body)).toBe('{"a":1}')
    expect(cache.get('other')).toBeNull()
  })

  it('keeps an answer for a day, not a millisecond more', () => {
    const { cache, advance } = setup()
    cache.put('k', { status: 200, type: '', body: body('x') })
    advance(CACHE_TTL_MS - 1)
    expect(cache.get('k')).not.toBeNull()
    advance(1)
    expect(cache.get('k')).toBeNull()
  })

  it('writing again restarts the day', () => {
    const { cache, advance } = setup()
    cache.put('k', { status: 200, type: '', body: body('old') })
    advance(20 * HOUR)
    cache.put('k', { status: 200, type: '', body: body('new') })
    advance(20 * HOUR)
    expect(new TextDecoder().decode(cache.get('k')!.body)).toBe('new')
  })

  it('purges expired answers and keeps the fresh ones', () => {
    const { cache, db, advance } = setup()
    cache.put('old', { status: 200, type: '', body: body('x') })
    advance(23 * HOUR)
    cache.put('fresh', { status: 404, type: '', body: body('') })
    advance(2 * HOUR)
    expect(cache.purge()).toBe(1)
    expect((db.prepare('SELECT key FROM http_cache').all() as { key: string }[]).map((r) => r.key)).toEqual(['fresh'])
  })

  it('drops expired answers by itself while writing, so the file stays at about a day', () => {
    const { cache, db, advance } = setup()
    cache.put('old', { status: 200, type: '', body: body('x') })
    advance(CACHE_TTL_MS + 2 * HOUR)
    cache.put('new', { status: 200, type: '', body: body('y') })
    expect((db.prepare('SELECT key FROM http_cache').all() as { key: string }[]).map((r) => r.key)).toEqual(['new'])
  })

  it('does not open the file until it is used', () => {
    let opened = 0
    createHttpCache(() => (opened++, openDatabase(':memory:')), () => 0)
    expect(opened).toBe(0)
  })
})
