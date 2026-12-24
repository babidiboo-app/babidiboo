import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { replay } from '@test/helpers/http'
import { createPoliteClient } from '../../http/polite'
import { createTmdbImageSource, tmdbImageUrl } from './images'

describe('tmdbImageUrl', () => {
  it('maps <size>/<file> onto TMDB image host', () => {
    expect(tmdbImageUrl('w342/v1tRXZ4JtD2Iv6fjkPvT4GiwslV.jpg')).toBe('https://image.tmdb.org/t/p/w342/v1tRXZ4JtD2Iv6fjkPvT4GiwslV.jpg')
    expect(tmdbImageUrl('original/abc_DEF-123.png')).toBe('https://image.tmdb.org/t/p/original/abc_DEF-123.png')
  })

  it.each([
    '',
    'v1tRXZ4JtD2Iv6fjkPvT4GiwslV.jpg',
    'w342/../secret.jpg',
    'w342/a/b.jpg',
    'big/abc123.jpg',
    'w342/abc123.exe',
    'w342/ab.jpg',
    'w342/abc123.jpg?x=1',
    'w342/https://evil.example/a.jpg'
  ])('refuses %j', (path) => {
    expect(tmdbImageUrl(path)).toBeNull()
  })
})

describe('createTmdbImageSource', () => {
  it('fetches through the polite client into the app cache folder, then serves from disk', async () => {
    const userData = await mkdtemp(join(tmpdir(), 'babi-tmdb-'))
    try {
      const script = replay([{ url: 'https://image.tmdb.org/t/p/w342/abcdef.jpg', body: Uint8Array.from([0xff, 0xd8, 0xff, 1]) }])
      const http = createPoliteClient({ transport: script.transport, sleep: async () => {} })
      const source = createTmdbImageSource({ http, paths: { userData, seeding: join(userData, 's'), bin: join(userData, 'b') } })
      expect((await source('w342/abcdef.jpg'))?.headers.get('content-type')).toBe('image/jpeg')
      expect((await source('w342/abcdef.jpg'))?.status).toBe(200)
      expect(await source('w342/../x.jpg')).toBeNull()
      expect(script.requests).toHaveLength(1)
      expect(script.requests[0]!.headers?.['user-agent']).toMatch(/babidiboo/)
    } finally {
      await rm(userData, { recursive: true, force: true })
    }
  })
})
