// Each recommended site's definition run against a recorded (or, where marked, hand-trimmed) answer.
import { describe, expect, it } from 'vitest'
import { fixture } from '@test/helpers/http'
import type { IndexerQuery } from '..'
import { bundledDefinition } from '../bundled'
import { parseDefinition } from './definition'
import { buildRequests, configVars, findDownload, infohashOf, parseResponse, parseSize, seedersFirst, type SiteConfig } from './execute'

function site(id: string, link: string, values: Record<string, string> = {}): SiteConfig {
  return { def: parseDefinition(bundledDefinition(id)!), link, values }
}

const movie: IndexerQuery = { media: 'movie', text: 'Dune Part Two' }
const music: IndexerQuery = { media: 'music', text: 'Linkin Park Meteora', artist: 'Linkin Park', album: 'Meteora' }

describe('parseSize', () => {
  it('reads units, thousands separators and decimal commas', () => {
    expect(parseSize('1.5 GB')).toBe(1.5 * 1024 ** 3)
    expect(parseSize('700 MiB')).toBe(700 * 1024 ** 2)
    expect(parseSize('1,234.5 MB')).toBe(Math.round(1234.5 * 1024 ** 2))
    expect(parseSize('1,5 Go')).toBe(1.5 * 1024 ** 3)
    expect(parseSize('4831838208')).toBe(4831838208)
  })
  it('reads the size out of a cell that holds more (1337x puts the seeders in a span inside the size cell)', () => {
    expect(parseSize('1.5 GB120')).toBe(1.5 * 1024 ** 3)
    expect(parseSize('790.4 MB58')).toBe(Math.round(790.4 * 1024 ** 2))
    expect(parseSize('11.5 GB 20')).toBe(Math.round(11.5 * 1024 ** 3))
  })
  it('gives null for text that is not a size', () => {
    expect(parseSize('n/a')).toBeNull()
    expect(parseSize('')).toBeNull()
  })
})

describe('infohashOf', () => {
  it('takes a bare hash or the one inside a magnet, lower-cased', () => {
    expect(infohashOf('ABCDEF0123456789ABCDEF0123456789ABCDEF01', null)).toBe('abcdef0123456789abcdef0123456789abcdef01')
    expect(infohashOf(null, 'magnet:?xt=urn:btih:ABCDEF0123456789ABCDEF0123456789ABCDEF01&dn=x')).toBe('abcdef0123456789abcdef0123456789abcdef01')
    expect(infohashOf('not a hash', 'magnet:?dn=x')).toBeNull()
  })
})

describe('sort order', () => {
  const select = (name: string, options: Record<string, string>) => ({ name, type: 'select', default: Object.keys(options)[0], options })
  it('picks the option that sorts by seeders, whatever the site calls it', () => {
    expect(seedersFirst(select('sort', { created: 'created', seeders: 'seeders', size: 'size' }))).toBe('seeders')
    expect(seedersFirst(select('sort', { date: 'created', seeds: 'seeders' }))).toBe('seeds')
  })
  it('leaves other settings, and sorts with no seeders option, alone', () => {
    expect(seedersFirst(select('sort', { created: 'created', size: 'size' }))).toBeUndefined()
    expect(seedersFirst(select('type', { seeders: 'seeders' }))).toBeUndefined()
    expect(seedersFirst({ name: 'sort', type: 'text' })).toBeUndefined()
  })
  it('puts it in .Config.sort unless the user chose another', () => {
    const def = parseDefinition(bundledDefinition('1337x')!)
    expect(configVars(def, 'https://1337x.to/', {})['.Config.sort']).toBe('seeders')
    expect(configVars(def, 'https://1337x.to/', { sort: 'size' })['.Config.sort']).toBe('size')
    expect(configVars(def, 'https://1337x.to/', {})['.Config.type']).toBe('desc')
  })
})

describe('YTS (json)', () => {
  const yts = site('yts', 'https://yts.gg/', {})
  it('asks the API host from the setting, with the keywords as the query term', () => {
    const [request] = buildRequests(yts, movie)
    const url = new URL(request!.url)
    expect(url.origin + url.pathname).toBe('https://movies-api.accel.li/api/v2/list_movies.json')
    expect(url.searchParams.get('query_term')).toBe('Dune Part Two')
    expect(request!.kind).toBe('json')
  })
  it('prefers the IMDb id when the query has one', () => {
    const [request] = buildRequests(yts, { ...movie, imdbId: 'tt15239678' })
    expect(new URL(request!.url).searchParams.get('query_term')).toBe('tt15239678')
  })
  it('makes one release per torrent of each movie, titled from the movie and the quality', () => {
    const found = parseResponse(yts, 'json', fixture('indexers', 'yts-search.json'), movie)
    expect(found).toHaveLength(6)
    const dune = found.find((c) => c.infohash?.startsWith('c2f364'))!
    expect(dune.title).toMatch(/^Dune: Part Two \(2024\)|^Dune Part Two \(2024\)/)
    expect(dune.title).toContain('1080p')
    expect(dune.title).toContain('BRRip')
    expect(dune.title).toContain('5.1')
    expect(dune.title.endsWith('-YTS')).toBe(true)
    expect(dune.sizeBytes).toBe(3285649981)
    expect(dune.seeders).toBe(100)
    expect(dune.torrentUrl).toMatch(/^https:\/\/yts\.gg\//)
    expect(dune.publishedAt).toBe(new Date(1715042479 * 1000).toISOString())
  })
  it('gives no results for a page that says zero movies', () => {
    const body = JSON.stringify({ status: 'ok', data: { movie_count: 0, limit: 50, page_number: 1 } })
    expect(parseResponse(yts, 'json', body, movie)).toEqual([])
  })
})

describe('LimeTorrents (html)', () => {
  const lime = site('limetorrents', 'https://www.limetorrents.fun/')
  it('puts the keywords in the path, percent-encoded', () => {
    const [request] = buildRequests(lime, music)
    expect(request!.url).toBe('https://www.limetorrents.fun/search/all/Linkin%20Park%20Meteora/seeds/1/')
  })
  it('reads rows, skips the sponsored ads and leaves the download for the details page', () => {
    const found = parseResponse(lime, 'html', fixture('indexers', 'limetorrents-search.html'), music)
    expect(found.length).toBeGreaterThan(0)
    expect(found.every((c) => c.title.length > 0 && !/Direct Download/.test(c.title))).toBe(true)
    const first = found[0]!
    expect(first.title).toBe('Linkin Park Meteora 20th d1')
    expect(first.sizeBytes).toBeCloseTo(3.56 * 1024 ** 3, -5)
    expect(first.seeders).toBe(2)
    expect(first.leechers).toBe(1)
    expect(first.magnet).toBeNull()
    expect(first.torrentUrl).toBeNull()
    expect(first.downloadPage).toBe('https://www.limetorrents.fun/Linkin-Park-Meteora-20th-d1-torrent-19812336.html')
    expect(first.category).toBe('Audio')
    expect(first.publishedAt).not.toBeNull()
  })
  it('finds the magnet on the details page, falling back to the second selector', () => {
    expect(findDownload(lime, fixture('indexers', 'limetorrents-details.html'))).toMatch(/^magnet:\?xt=urn:btih:3E51ECB6/)
    const torrentFirst = site('limetorrents', 'https://www.limetorrents.fun/', { primarydownloadlink: '//itorrents.' })
    expect(findDownload(torrentFirst, fixture('indexers', 'limetorrents-details.html'))).toBe(
      'https://itorrents.net/torrent/3E51ECB63B987A58B64F808F87A66092C37CC3B8.torrent?title=Meteora'
    )
    expect(findDownload(lime, '<html><body>nothing</body></html>')).toBeNull()
  })
})

describe('1337x (html, hand-trimmed page)', () => {
  const leet = site('1337x', 'https://1337x.to/')
  it('asks for at most the paths of the definition, each once', () => {
    const urls = buildRequests(leet, movie).map((r) => r.url)
    expect(urls[0]).toBe('https://1337x.to/sort-search/Dune%20Part%20Two/seeders/desc/1/')
    expect(new Set(urls).size).toBe(urls.length)
  })
  it('asks for the best-seeded copies first: a season pack is not among the newest hits of "The Bear S01"', () => {
    const [request] = buildRequests(leet, { media: 'tv', text: 'The Bear S01', season: 1 })
    expect(request!.url).toBe('https://1337x.to/sort-search/The%20Bear%20S01/seeders/desc/1/')
  })
  it('keeps the sort the user chose in the account form over ours', () => {
    const [request] = buildRequests(site('1337x', 'https://1337x.to/', { sort: 'time' }), movie)
    expect(request!.url).toBe('https://1337x.to/sort-search/Dune%20Part%20Two/time/desc/1/')
  })
  it('reads title, size, counts, category and the three date flavours', () => {
    const now = Date.now()
    const found = parseResponse(leet, 'html', fixture('indexers', '1337x-search.html'), movie)
    expect(found.map((c) => c.title)).toEqual([
      'Dune Part Two 2024 1080p WEB-DL DDP 5.1 Atmos H 264-GROUP',
      'Dune Part Two 2024 2160p UHD BluRay x265 10bit HDR DTS HD MA 7 1-FRAME',
      'The Bear S02E05 1080p WEB H264-NHTFS',
      'Dune Part Two 2024 720p CAM x264-LOWSEED'
    ])
    const [a, b, c] = found
    expect(a!.sizeBytes).toBe(Math.round(4.5 * 1024 ** 3))
    expect(a!.seeders).toBe(1234)
    expect(a!.leechers).toBe(56)
    expect(a!.downloadPage).toBe('https://1337x.to/torrent/5801234/Dune-Part-Two-2024-1080p-WEB-DL-DDP5-1-Atmos-H-264-GROUP/')
    expect(a!.category).toBe('Movies/HD')
    expect(b!.publishedAt!.slice(0, 10)).toBe('2024-04-18')
    expect(c!.seeders).toBe(2310)
    expect(Math.abs(Date.parse(c!.publishedAt!) - now)).toBeLessThan(36 * 3600 * 1000)
  })
  it('takes the magnet from the details page', () => {
    expect(findDownload(leet, fixture('indexers', '1337x-details.html'))).toMatch(/^magnet:\?xt=urn:btih:ABCDEF/)
  })
})

describe('EZTV (html, hand-trimmed page)', () => {
  // Not shipped any more (the site was hacked); its definition stays as the sample of an old-style one.
  const eztv: SiteConfig = { def: parseDefinition(fixture('indexers', 'eztv.yml')), link: 'https://eztvx.to/', values: {} }
  it('searches by slug, after dropping a bare season tag', () => {
    const [request] = buildRequests(eztv, { media: 'tv', text: 'The Bear S02', season: 2 })
    expect(request!.url).toBe('https://eztvx.to/search/The-Bear')
    expect(request!.headers.cookie).toContain('sort_no=100')
  })
  it('reads magnets, sizes, ages and seeders; skips rows with no magnet', () => {
    const found = parseResponse(eztv, 'html', fixture('indexers', 'eztv-search.html'), { media: 'tv', text: 'The Bear' })
    expect(found.map((c) => c.title)).toEqual(['The Bear S02E05 1080p WEB H264-NHTFS', 'The Bear S02E04 720p WEB H264-NHTFS'])
    expect(found[0]!.magnet).toMatch(/^magnet:\?xt=urn:btih:00112233/)
    expect(found[0]!.infohash).toBe('00112233445566778899aabbccddeeff00112233')
    expect(found[0]!.sizeBytes).toBe(Math.round(1.2 * 1024 ** 3))
    expect(found[0]!.seeders).toBe(1523)
    expect(found[1]!.seeders).toBe(310)
    expect(Date.now() - Date.parse(found[0]!.publishedAt!)).toBeGreaterThan(2 * 86_400_000)
  })
})

describe('C411 (torznab xml, hand-written answer)', () => {
  const c411 = site('c411', 'https://c411.org/', { apikey: 'KEY' })
  it('sends the key, the search type and the IMDb id, and keeps empty inputs out', () => {
    const [request] = buildRequests(c411, { media: 'movie', text: 'Dune Part Two', imdbId: 'tt15239678' })
    const params = new URL(request!.url).searchParams
    expect(params.get('apikey')).toBe('KEY')
    expect(params.get('t')).toBe('movie')
    expect(params.get('imdbid')).toBe('tt15239678')
    expect(params.has('season')).toBe(false)
    expect(params.get('cat')).toBeTruthy()
  })
  it('reads torznab attributes', () => {
    const found = parseResponse(c411, 'xml', fixture('indexers', 'c411-search.xml'), movie)
    expect(found).toHaveLength(2)
    expect(found[0]).toMatchObject({
      title: 'Dune.Part.Two.2024.MULTi.1080p.WEB.H264-GRP',
      sizeBytes: 4831838208,
      seeders: 42,
      leechers: 45,
      infohash: '0123456789abcdef0123456789abcdef01234567',
      publishedAt: '2026-01-18T04:05:41.000Z'
    })
    expect(found[0]!.torrentUrl).toBe('https://c411.org/api/torznab/download/12345?apikey=KEY')
  })
  it('can rewrite MULTi in the title when the user asks', () => {
    const picky = site('c411', 'https://c411.org/', { apikey: 'KEY', multilang: 'true', multilanguage: 'FRENCH' })
    expect(parseResponse(picky, 'xml', fixture('indexers', 'c411-search.xml'), movie)[0]!.title).toBe('Dune.Part.Two.2024.FRENCH.1080p.WEB.H264-GRP')
  })
})

describe('category ids listed under several categories (Nyaa, hand-written definition)', () => {
  const nyaa: SiteConfig = {
    def: parseDefinition(`id: nyaasi
name: Nyaa.si
links: [https://nyaa.si/]
caps:
  categorymappings:
    - {id: 1_2, cat: TV/Anime}
    - {id: 1_2, cat: Movies/Other}
    - {id: 4_1, cat: TV}
search:
  paths: [{path: /}]
  rows: {selector: tr}
  fields:
    title: {selector: td.t}
    category: {selector: td.c}
    download: {selector: a, attribute: href}
`),
    link: 'https://nyaa.si/',
    values: {}
  }
  const page = '<table><tr><td class="c">1_2</td><td class="t">Dragon Ball Z - Movie 9 - Bojack Unbound</td><td><a href="magnet:?xt=urn:btih:0123456789abcdef0123456789abcdef01234567">m</a></td></tr><tr><td class="c">4_1</td><td class="t">Some drama</td><td><a href="magnet:?xt=urn:btih:abcdef0123456789abcdef0123456789abcdef01">m</a></td></tr></table>'
  it('takes the category of the kind asked for, so a film search keeps anime films', () => {
    const found = parseResponse(nyaa, 'html', page, { media: 'movie', text: 'Bojack Unbound' })
    expect(found.map((c) => c.category)).toEqual(['Movies/Other', 'TV'])
  })
  it('takes the first one when none is of that kind', () => {
    expect(parseResponse(nyaa, 'html', page, { media: 'music', text: 'x' })[0]!.category).toBe('TV/Anime')
    expect(parseResponse(nyaa, 'html', page, { media: 'tv', text: 'x' })[0]!.category).toBe('TV/Anime')
  })
})
