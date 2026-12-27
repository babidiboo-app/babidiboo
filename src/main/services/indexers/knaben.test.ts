import { describe, expect, it } from 'vitest'
import { createPoliteClient } from '../../http/polite'
import { fixture, replay } from '@test/helpers/http'
import { KNABEN_API, searchKnaben } from './knaben'

const body = JSON.parse(fixture('indexers', 'knaben-search.json')) as { hits: Record<string, unknown>[] }

function client(steps: Parameters<typeof replay>[0]) {
  const r = replay(steps)
  return { r, http: createPoliteClient({ transport: r.transport, sleep: async () => {} }) }
}

describe('searchKnaben', () => {
  it('asks for the right categories and maps hits to releases', async () => {
    const { r, http } = client([{ url: KNABEN_API, method: 'POST', body }])
    const out = await searchKnaben(http, { media: 'music', text: 'Linkin Park Meteora' })
    expect(JSON.parse(r.requests[0]!.body as string)).toMatchObject({ query: 'Linkin Park Meteora', categories: [1000000, 1001000, 1002000], hide_unsafe: true })
    expect(out).toHaveLength(6)
    expect(out[0]).toMatchObject({
      definitionId: 'knaben',
      private: false,
      infohash: '3e51ecb63b987a58b64f808f87a66092c37cc3b8',
      seeders: 61,
      leechers: 6,
      sizeBytes: 1018943242,
      publishedAt: '2026-06-18T21:01:00.000Z'
    })
    expect(out[0]!.magnet).toMatch(/^magnet:\?xt=urn:btih:/)
  })

  it('asks for the best-seeded copies first: its one page of "The Bear S01" must hold the season packs, not other shows\' newest episodes', async () => {
    const { r, http } = client([{ url: KNABEN_API, method: 'POST', body: { hits: [] } }])
    await searchKnaben(http, { media: 'tv', text: 'The Bear S01', season: 1 })
    expect(JSON.parse(r.requests[0]!.body as string)).toMatchObject({ query: 'The Bear S01', order_by: 'seeders', order_direction: 'desc', size: 100 })
  })

  it('uses the video categories for movies and tv, and the books and audiobooks ones for those', async () => {
    const { r, http } = client([
      { url: KNABEN_API, method: 'POST', body: { hits: [] } },
      { url: KNABEN_API, method: 'POST', body: { hits: [] } },
      { url: KNABEN_API, method: 'POST', body: { hits: [] } },
      { url: KNABEN_API, method: 'POST', body: { hits: [] } }
    ])
    await searchKnaben(http, { media: 'movie', text: 'x' })
    await searchKnaben(http, { media: 'tv', text: 'x' })
    await searchKnaben(http, { media: 'book', text: 'x' })
    await searchKnaben(http, { media: 'audiobook', text: 'x' })
    expect(r.requests.map((q) => JSON.parse(q.body as string).categories)).toEqual([
      [3000000, 3001000, 3003000, 3004000],
      [2000000, 2001000, 2003000],
      [9000000, 9001000, 9002000],
      [1003000]
    ])
  })

  it('drops dead rows and rows with nothing to download, and reads zoneless dates as Central European time', async () => {
    const hit = (over: Record<string, unknown>) => ({ title: 'T', seeders: 5, peers: 1, bytes: 1, ...over })
    const { http } = client([
      {
        url: KNABEN_API,
        method: 'POST',
        body: {
          hits: [
            hit({ hash: 'a'.repeat(40), seeders: 0 }),
            hit({ seeders: 4 }),
            hit({ magnetUrl: `magnet:?xt=urn:btih:${'B'.repeat(40)}`, date: '2026-01-01T10:00:00' }),
            hit({ link: 'https://x.test/a.torrent', date: 'not a date' })
          ]
        }
      }
    ])
    const out = await searchKnaben(http, { media: 'movie', text: 'x' })
    expect(out).toHaveLength(2)
    expect(out[0]).toMatchObject({ infohash: 'b'.repeat(40), publishedAt: '2026-01-01T09:00:00.000Z' })
    expect(out[1]).toMatchObject({ torrentUrl: 'https://x.test/a.torrent', infohash: null, publishedAt: null })
  })

  it('reads the names some sites leave encoded', async () => {
    const names = ['Lucky Luke T01 &agrave; T72', "L\\'incal"]
    const { http } = client([{ url: KNABEN_API, method: 'POST', body: { hits: names.map((title, i) => ({ title, seeders: 5, peers: 1, bytes: 1, hash: String(i).repeat(40) })) } }])
    expect((await searchKnaben(http, { media: 'book', text: 'x' })).map((r) => r.title)).toEqual(['Lucky Luke T01 à T72', "L'incal"])
  })

  it('lets a failing answer reach the caller', async () => {
    const { http } = client([{ url: KNABEN_API, method: 'POST', status: 500, body: 'oops' }])
    await expect(searchKnaben(http, { media: 'movie', text: 'x' })).rejects.toBeTruthy()
  })
})
