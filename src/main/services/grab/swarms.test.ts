import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { HttpRequest } from '../../http/polite'
import type { RawRelease } from '../indexers'
import { dropFakeBatches } from './fakes'
import { mergeReleases } from './search'
import { createSwarms, parseScrape } from './swarms'

const hash = (n: number): string => n.toString(16).padStart(2, '0').repeat(20)
const copy = (n: number, seeders: number, more: Partial<RawRelease> = {}): RawRelease => ({
  title: `Copy ${n}`, site: 'LimeTorrents', definitionId: 'limetorrents', private: false, sizeBytes: 1000 + n, seeders,
  leechers: 0, magnet: null, torrentUrl: `https://x.example/${n}`, infohash: hash(n), publishedAt: null, ...more
})
const scrape = (counts: Record<string, number>): Uint8Array =>
  Buffer.concat([
    Buffer.from('d5:filesd'),
    ...Object.entries(counts).flatMap(([h, n]) => [Buffer.from('20:'), Buffer.from(h, 'hex'), Buffer.from(`d8:completei${n}e10:downloadedi7e10:incompletei3ee`)]),
    Buffer.from('ee')
  ])

/** `answers`: what each tracker says; a missing one fails. */
function setup(answers: { opentrackr?: Record<string, number>; dler?: Record<string, number> }, socks: () => Promise<string> = async () => '127.0.0.1:1') {
  const urls: string[] = []
  const log = { starts: 0, stops: 0 }
  const swarms = createSwarms({
    tor: { acquire: async () => { log.starts++; return { socks: await socks(), release: () => void log.stops++ } } },
    transport: () => async (request: HttpRequest) => {
      urls.push(request.url)
      const said = request.url.includes('opentrackr') ? answers.opentrackr : request.url.includes('dler') ? answers.dler : undefined
      if (!said) throw new Error('refused')
      return { status: 200, headers: {}, body: scrape(said) }
    }
  })
  const seeders = async (...releases: RawRelease[]) => (await swarms.correct(releases)).map((r) => r.seeders)
  return { swarms, urls, log, answers, seeders }
}

describe('parseScrape', () => {
  it('reads hashes whose bytes look like the format itself', () => {
    const odd = Buffer.from('ee20:d8:completei9eee', 'latin1').subarray(0, 20).toString('hex')
    expect(parseScrape(scrape({ [odd]: 4, [hash(255)]: 409 }))).toEqual(new Map([[odd, 4], [hash(255), 409]]))
  })
  it('knows nothing from an empty or foreign answer', () => {
    expect(parseScrape(Buffer.from('d5:filesdee')).size).toBe(0)
    expect(parseScrape(Buffer.from('<html>no</html>')).size).toBe(0)
  })
})

describe('real sharer counts', () => {
  beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }))
  afterEach(() => void vi.useRealTimers())

  it('lowers an inflated number, and one no tracker has heard of to 0', async () => {
    const h = setup({ opentrackr: { [hash(1)]: 2 }, dler: { [hash(1)]: 4 } })
    expect(await h.seeders(copy(1, 234), copy(2, 1316))).toEqual([4, 0])
  })

  it('never raises, and leaves a gap that is not large', async () => {
    const h = setup({ opentrackr: { [hash(1)]: 900, [hash(2)]: 40 } })
    expect(await h.seeders(copy(1, 100), copy(2, 100))).toEqual([100, 100])
  })

  it('leaves copies near the limit of 5 alone, without asking', async () => {
    const h = setup({ opentrackr: {} })
    expect(await h.seeders(copy(1, 19), copy(2, 6))).toEqual([19, 6])
    expect(h.urls).toEqual([])
  })

  it('keeps every number when the main tracker is silent or Tor cannot start', async () => {
    expect(await setup({ dler: {} }).seeders(copy(1, 500))).toEqual([500])
    const blocked = setup({ opentrackr: {} }, async () => { throw new Error('blocked') })
    expect(await blocked.seeders(copy(1, 500))).toEqual([500])
    expect(await blocked.seeders(copy(1, 500))).toEqual([500])
    expect(blocked.log.starts).toBe(1)
  })

  it('stops waiting for a Tor that does not come up', async () => {
    const h = setup({ opentrackr: {} }, () => new Promise(() => {}))
    const { swarms } = h
    const got = swarms.correct([copy(1, 500)])
    vi.useRealTimers()
    expect((await got)[0]!.seeders).toBe(500)
  }, 6_000)

  it('never asks about private copies or copies of other trackers only', async () => {
    const h = setup({ opentrackr: {} })
    const elsewhere = `magnet:?xt=urn:btih:${hash(2)}&tr=${encodeURIComponent('http://bt.other.example/ann')}`
    const both = `${elsewhere.replace(hash(2), hash(3))}&tr=${encodeURIComponent('udp://tracker.opentrackr.org:1337/announce')}`
    expect(await h.seeders(copy(1, 500, { private: true }), copy(2, 500, { magnet: elsewhere }), copy(3, 500, { magnet: both }))).toEqual([500, 500, 0])
    for (const url of h.urls) expect(url.split('info_hash=')).toHaveLength(2)
  })

  it('asks for 120 copies in requests of at most 50, each once', async () => {
    const h = setup({ opentrackr: {} })
    await h.seeders(...Array.from({ length: 120 }, (_, i) => copy(i, 100)))
    const sizes = h.urls.filter((u) => u.includes('opentrackr')).map((u) => u.split('info_hash=').length - 1)
    expect(sizes).toEqual([50, 50, 20])
  })

  it('an inflated number does not come back with a later search, even when the trackers have gone silent', async () => {
    const h = setup({ opentrackr: { [hash(1)]: 2 } })
    const pool = mergeReleases([], await h.swarms.correct([copy(1, 234)]))
    delete h.answers.opentrackr
    expect(mergeReleases(pool, await h.swarms.correct([copy(1, 234)]))[0]!.seeders).toBe(2)
  })

  it('shares one Tor between searches, stops it when idle, and drops one that went dead', async () => {
    const h = setup({ opentrackr: {} })
    h.swarms.warm()
    await h.seeders(copy(1, 100))
    expect(h.log).toEqual({ starts: 1, stops: 0 })
    await vi.advanceTimersByTimeAsync(3 * 60_000)
    expect(h.log).toEqual({ starts: 1, stops: 1 })
    delete h.answers.opentrackr
    await h.seeders(copy(2, 100))
    await vi.advanceTimersByTimeAsync(0)
    expect(h.log).toEqual({ starts: 2, stops: 2 })
  })
})

describe('made-up batches', () => {
  const batch = (names: string[], more: Partial<RawRelease> = {}) => names.map((title, i) => copy(i, 1000 + i, { title, sizeBytes: 792_230_625, ...more }))
  const intouchables = ['The Intouchables 2011 (French) BDRip 480p', 'The Intouchables 2011 (Italian) DVDScr', 'The Intouchables 2011 [Japanese] DVDRip 480p']

  it('drops one size announced in three languages, and nothing else', () => {
    const real = copy(9, 50, { title: 'Intouchables 2011 FRENCH 1080p' })
    expect(dropFakeBatches([...batch(intouchables), real])).toEqual([real])
  })

  it.each([
    ['two languages', batch(['Lupin S01 FRENCH 1080p', 'Lupin S01 ENGLISH 1080p', 'Lupin S01 COMPLETE FRENCH 1080p'])],
    ['few sharers', batch(intouchables, { seeders: 60 })],
    ['a language in the title itself', batch(['The Italian Job 1080p', 'The Italian Job FRENCH 1080p', 'The Italian Job GERMAN 1080p'])],
    ['episodes of one size', batch(['Frieren S02E04 VOSTFR', 'Frieren S02E05 1080p', 'Frieren S02E06 1080p'])]
  ])('keeps %s', (_, releases) => {
    expect(dropFakeBatches(releases)).toHaveLength(releases.length)
  })
})
