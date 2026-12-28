import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BackupSite } from '@shared/types'
import { createEventBus } from '../../app/events'
import { createPoliteClient, type HttpRequest, type HttpResponse, type Transport } from '../../http/polite'
import { createBuildsSource } from '../builds/source'
import { createSecretStore } from '../settings/secrets'
import { createSettingsService, platformDefaults } from '../settings'
import { CheckNeededError, type CloudflareSolver } from '../cloudflare'
import { createTestDb } from '@test/helpers/db'
import { fixture } from '@test/helpers/http'
import { testDns } from '@test/helpers/dns'
import { createIndexersService, DETAIL_PAGES_PER_SITE, type IndexersService } from '.'
import { BASE_COOLDOWN_MS, createHealthStore, freshHealth } from './health'

const encode = (body: string | object): Uint8Array => new TextEncoder().encode(typeof body === 'string' ? body : JSON.stringify(body))
const ok = (body: string | object, headers: Record<string, string> = {}): HttpResponse => ({ status: 200, headers, body: encode(body) })

type Handler = (request: HttpRequest) => HttpResponse | Promise<HttpResponse>
interface Route {
  match: RegExp
  handle: Handler
}

const defA = `id: alpha
name: Alpha
type: public
links: ["https://alpha1.test/", "https://alpha2.test/"]
caps:
  categorymappings:
    - {id: 1, cat: Movies/HD}
search:
  paths:
    - path: api/search
      response: {type: json}
  inputs: {q: "{{ .Keywords }}"}
  rows: {selector: hits}
  fields:
    title: {selector: name}
    category: {text: 1}
    infohash: {selector: hash}
    seeders: {selector: s}
    leechers: {selector: l}
    size: {selector: size}
`
const defBeta = defA.replace(/alpha/g, 'beta').replace('Alpha', 'Beta').replace('Movies/HD', 'TV/HD')

const hit = (name: string, hash: string, s: number) => ({ hits: [{ name, hash, s, l: 1, size: 1000 }] })
const HASH_A = 'a'.repeat(40)
const HASH_B = 'b'.repeat(40)

function setup(
  options: {
    recommended?: (string | { id: string; music: boolean; video: boolean; books?: boolean })[]
    /** The backup sites of the stored recommended file (default: none). */
    backups?: BackupSite[]
    useRecommended?: boolean
    routes?: Route[]
    definitions?: Record<string, string>
    cloudflare?: CloudflareSolver
    siteDeadlineMs?: number
    firstAnswerMs?: number
  } = {}
) {
  const db = createTestDb()
  const events = createEventBus()
  const settings = createSettingsService({
    db,
    events,
    secrets: createSecretStore(db, { available: () => false, encrypt: (p) => encode(p), decrypt: (d) => new TextDecoder().decode(d) }),
    defaults: platformDefaults({ videos: '/v', music: '/m', documents: '/d' })
  })
  if (options.useRecommended === false) settings.update({ sites: { useRecommended: false } })
  const put = (name: string, body: string | object) =>
    db.prepare('INSERT INTO feeds (name, fetched_at, etag, body) VALUES (?, ?, NULL, ?)').run(name, new Date(0).toISOString(), encode(body))
  for (const [id, yaml] of Object.entries(options.definitions ?? {})) put(`prowlarr:def:${id}`, yaml)
  if (options.recommended)
    put('recommended', {
      sites: options.recommended.map((r) => (typeof r === 'string' ? { id: r, name: r, music: true, video: true } : { ...r, name: r.id })),
      languages: [],
      backups: options.backups ?? []
    })

  const requests: HttpRequest[] = []
  const routes = options.routes ?? []
  const transport: Transport = async (request) => {
    requests.push(request)
    const route = routes.find((r) => r.match.test(request.url))
    if (!route) throw new Error(`No route for ${request.url}`)
    return route.handle(request)
  }
  const http = createPoliteClient({ transport, sleep: async () => {} })
  let clock = Date.parse('2026-10-20T12:00:00Z')
  const cloudflare: CloudflareSolver = options.cloudflare ?? { clearance: () => Promise.reject(new Error('no check expected')), refused: () => {} }
  const service: IndexersService = createIndexersService({ db, http, events, paths: { userData: '', seeding: '', bin: '' }, settings, dns: testDns }, cloudflare, {
    builds: createBuildsSource({ http, tor: null, webRefused: null, log: () => {} }),
    browserHttp: http,
    sleep: async () => {},
    now: () => clock,
    autoRefresh: false,
    ...(options.siteDeadlineMs !== undefined ? { siteDeadlineMs: options.siteDeadlineMs } : {}),
    ...(options.firstAnswerMs !== undefined ? { firstAnswerMs: options.firstAnswerMs } : {})
  })
  return { service, settings, db, requests, advance: (ms: number) => void (clock += ms), urls: () => requests.map((r) => r.url) }
}

const alphaUp: Route = { match: /^https:\/\/alpha\d\.test\/api\/search/, handle: () => ok(hit('Dune 2024 1080p', HASH_A, 50)) }

const down = (): Handler => () => {
  throw new Error('connect ECONNREFUSED')
}

const c411Answers: Route = { match: /c411\.org/, handle: () => ok(fixture('indexers', 'c411-search.xml')) }

describe('accounts', () => {
  it('saves an account for a catalog site, keeps the credentials in secrets and lists it', async () => {
    const { service, settings } = setup({ routes: [c411Answers] })
    const account = await service.saveAccount({ definitionId: 'c411', credentials: { apikey: ' secret-key ' }, enabled: true })
    expect(account).toMatchObject({ definitionId: 'c411', enabled: true, private: true })
    expect(JSON.parse(settings.siteSecret('c411')!)).toEqual({ apikey: 'secret-key' })
    expect(service.accounts()).toEqual([account])
  })

  it('updating an account keeps its id and replaces the credentials', async () => {
    const { service, settings } = setup({ routes: [c411Answers] })
    const first = await service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'one' }, enabled: true })
    const second = await service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'two' }, enabled: false })
    expect(second.id).toBe(first.id)
    expect(second.enabled).toBe(false)
    expect(service.accounts()).toHaveLength(1)
    expect(JSON.parse(settings.siteSecret('c411')!)).toEqual({ apikey: 'two' })
  })

  it('refuses an unknown site and a missing required field, saving nothing', async () => {
    const { service, settings } = setup()
    await expect(service.saveAccount({ definitionId: 'no-such-site', credentials: {}, enabled: true })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    await expect(service.saveAccount({ definitionId: 'c411', credentials: { apikey: '   ' }, enabled: true })).rejects.toMatchObject({ code: 'INVALID_REQUEST' })
    expect(service.accounts()).toEqual([])
    expect(settings.siteSecret('c411')).toBeNull()
  })

  it('removing an account deletes its secret; an unknown id is NOT_FOUND', async () => {
    const { service, settings } = setup({ routes: [c411Answers] })
    const account = await service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'k' }, enabled: true })
    service.removeAccount(account.id)
    expect(service.accounts()).toEqual([])
    expect(settings.siteSecret('c411')).toBeNull()
    expect(() => service.removeAccount(account.id)).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
  })
})

describe('catalog and recommended', () => {
  it('serves the bundled recommended set with no network', async () => {
    const { service, requests } = setup()
    const rec = await service.recommended()
    expect(rec.sites.map((s) => s.id)).toEqual(['1337x', 'limetorrents', 'knaben', 'yts'])
    expect(rec.languages.find((l) => l.language === 'fr')?.trackers.map((t) => t.id)).toEqual(['c411'])
    expect(requests).toEqual([])
  })

  it('lists every shipped site with what it carries, Knaben included, and none that needs a captcha or carries no video, music or books', async () => {
    const { service, requests } = setup()
    const all = await service.catalog()
    expect(all.length).toBeGreaterThan(100)
    expect(all.every((e) => e.media.length > 0)).toBe(true)
    expect(all.find((e) => e.id === 'knaben')).toMatchObject({ privacy: 'public', media: ['movie', 'tv', 'music', 'book'], fields: [] })
    expect(all.find((e) => e.id === 'c411')).toMatchObject({ privacy: 'private' })
    expect(all.filter((e) => e.privacy === 'public').length).toBeGreaterThan(10)
    expect(requests).toEqual([])
  })
})

describe('search', () => {
  it('returns releases with a plain infohash and the site that gave them', async () => {
    const { service } = setup({ recommended: ['alpha'], definitions: { alpha: defA }, routes: [alphaUp] })
    const out = await service.search({ media: 'movie', text: 'dune' })
    expect(out).toEqual([
      { title: 'Dune 2024 1080p', site: 'alpha', siteLanguage: 'en', definitionId: 'alpha', private: false, sizeBytes: 1000, seeders: 50, leechers: 1, magnet: null, torrentUrl: null, infohash: HASH_A, publishedAt: null }
    ])
  })

  it('tries the next listed address when the first fails, and remembers the one that worked', async () => {
    const { service, urls } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [
        { match: /alpha1\.test/, handle: down() },
        { match: /alpha2\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) }
      ]
    })
    expect(await service.search({ media: 'movie', text: 'dune' })).toHaveLength(1)
    expect(urls().map((u) => new URL(u).host)).toEqual(['alpha1.test', 'alpha2.test'])
    await service.search({ media: 'movie', text: 'dune' })
    expect(urls().slice(2).map((u) => new URL(u).host)).toEqual(['alpha2.test'])
  })

  it('one failing site never fails the search', async () => {
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: defBeta.replace('TV/HD', 'Movies/HD') },
      routes: [alphaUp, { match: /beta\d\.test/, handle: () => ({ status: 500, headers: {}, body: encode('boom') }) }]
    })
    const out = await service.search({ media: 'movie', text: 'dune' })
    expect(out.map((r) => r.definitionId)).toEqual(['alpha'])
  })

  it('logs one line per search: what each site gave, how fast, and why a site gave nothing', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      const { service } = setup({
        recommended: ['alpha', 'beta'],
        definitions: { alpha: defA, beta: defBeta.replace('TV/HD', 'Movies/HD') },
        routes: [alphaUp, { match: /beta\d\.test/, handle: () => ({ status: 503, headers: {}, body: encode('busy') }) }]
      })
      await service.search({ media: 'movie', text: 'dune', imdbId: 'tt15239678' })
      const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[indexers]'))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(/^\[indexers\] "dune" \(movie, tt15239678\): alpha 1 in \d+\.\d s; beta none in \d+\.\d s: .*503/)
    } finally {
      info.mockRestore()
    }
  })

  it('a site whose definition is missing, or answers nonsense, is skipped', async () => {
    const { service } = setup({
      recommended: ['alpha', 'ghost'],
      definitions: { alpha: defA },
      routes: [{ match: /alpha\d\.test/, handle: () => ok('<html>not json</html>') }]
    })
    expect(await service.search({ media: 'movie', text: 'dune' })).toEqual([])
  })

  it('switches a site off after three failed rounds, skips it, then probes it again after the cool-down', async () => {
    let up = false
    const { service, urls, advance } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [{ match: /alpha\d\.test/, handle: (r) => (up ? ok(hit('Dune', HASH_A, 5)) : down()(r)) }]
    })
    const q = { media: 'movie', text: 'dune' } as const
    for (let round = 0; round < 3; round++) await service.search(q)
    expect(urls()).toHaveLength(6)
    expect(await service.search(q)).toEqual([])
    expect(urls()).toHaveLength(6)
    advance(BASE_COOLDOWN_MS)
    up = true
    expect(await service.search(q)).toHaveLength(1)
    // healthy again: no more cool-down
    expect(await service.search(q)).toHaveLength(1)
  })

  it('a failed probe keeps the site off for longer', async () => {
    const { service, urls, advance } = setup({ recommended: ['alpha'], definitions: { alpha: defA }, routes: [{ match: /alpha\d\.test/, handle: down() }] })
    const q = { media: 'movie', text: 'dune' } as const
    for (let round = 0; round < 3; round++) await service.search(q)
    advance(BASE_COOLDOWN_MS)
    await service.search(q)
    expect(urls()).toHaveLength(8)
    advance(BASE_COOLDOWN_MS)
    await service.search(q)
    expect(urls()).toHaveLength(8)
    advance(BASE_COOLDOWN_MS)
    await service.search(q)
    expect(urls()).toHaveLength(10)
  })

  it('does not ask a site that has nothing for that kind of media', async () => {
    const { service, requests } = setup({ recommended: ['alpha'], definitions: { alpha: defA }, routes: [alphaUp] })
    expect(await service.search({ media: 'tv', text: 'the bear' })).toEqual([])
    expect(requests).toEqual([])
  })

  it('drops rows the site files under another kind of media', async () => {
    const mixed = { hits: [{ name: 'Dune', hash: HASH_A, s: 5, l: 1, size: 1 }] }
    const { service } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA.replace('{id: 1, cat: Movies/HD}', '{id: 1, cat: Movies/HD}\n    - {id: 2, cat: PC/Games}').replace('category: {text: 1}', 'category: {text: 2}') },
      routes: [{ match: /alpha/, handle: () => ok(mixed) }]
    })
    expect(await service.search({ media: 'movie', text: 'dune' })).toEqual([])
  })

  it('does not ask a TV-only site that lists its categories the old way (a plain id to category map) for a movie', async () => {
    const eztvLike = `id: tvonly
name: TvOnly
type: public
links: ["https://tvonly.test/"]
caps:
  categories:
    1: TV
search:
  paths:
    - path: api/search
      response: {type: json}
  inputs: {q: "{{ .Keywords }}"}
  rows: {selector: hits}
  fields:
    title: {selector: name}
    infohash: {selector: hash}
    seeders: {selector: s}
    leechers: {selector: l}
    size: {selector: size}
`
    const { service, requests } = setup({
      recommended: ['tvonly'],
      definitions: { tvonly: eztvLike },
      routes: [{ match: /tvonly\.test/, handle: () => ok(hit('The Bear S01E01', HASH_A, 5)) }]
    })
    expect(await service.search({ media: 'movie', text: 'night of the living dead' })).toEqual([])
    expect(requests).toEqual([])
    expect(await service.search({ media: 'tv', text: 'the bear' })).toHaveLength(1)
    expect(requests).toHaveLength(1)
  })

  it('asks for a book only the sites that carry books, in their book categories, even when the published file does not say which do', async () => {
    const library = defA
      .replaceAll('alpha', 'library')
      .replace('{id: 1, cat: Movies/HD}', '{id: 1, cat: Movies/HD}\n    - {id: 7, cat: Books/Comics}')
      .replace('category: {text: 1}', 'category: {text: 7}')
      .replace('inputs: {', `inputs: {cat: '{{ join .Categories "," }}', `)
    const { service, urls } = setup({
      recommended: ['alpha', 'library', { id: 'beta', music: true, video: true, books: false }],
      definitions: { alpha: defA, library, beta: defBeta.replace('TV/HD', 'Books') },
      routes: [{ match: /library1\.test/, handle: () => ok(hit('Blacksad T03', HASH_A, 5)) }]
    })
    expect((await service.search({ media: 'book', text: 'blacksad', author: 'Juan Diaz Canales' })).map((r) => r.title)).toEqual(['Blacksad T03'])
    expect(urls()).toHaveLength(1)
    expect(new URL(urls()[0]!).searchParams.get('cat')).toBe('7')
  })

  it('asks for an audiobook the sites that carry them; where the category does not say, the name must', async () => {
    const site = (id: string, category: string) => defA.replaceAll('alpha', id).replace('Movies/HD', category)
    const answer = { hits: [...hit('Dune - Frank Herbert', HASH_A, 5).hits, ...hit('Dune [Audiobook]', HASH_B, 5).hits] }
    const { service, urls } = setup({
      recommended: ['aloud', 'songs', 'mixed'],
      definitions: { aloud: site('aloud', 'Audio/Audiobook'), songs: site('songs', 'Audio/MP3'), mixed: site('mixed', 'Audio/Audiobook').replace('category: {text: 1}', 'category: {text: 99}') },
      routes: [
        { match: /aloud1\.test/, handle: () => ok(hit('Dune - Frank Herbert', 'c'.repeat(40), 5)) },
        { match: /mixed1\.test/, handle: () => ok(answer) }
      ]
    })
    const found = await service.search({ media: 'audiobook', text: 'dune' })
    expect(found.map((r) => [r.definitionId, r.title]).sort()).toEqual([
      ['aloud', 'Dune - Frank Herbert'],
      ['mixed', 'Dune [Audiobook]']
    ])
    expect(urls().some((url) => url.includes('songs'))).toBe(false)
  })

  it('honours the recommended file: a site flagged as not carrying music is not asked for music', async () => {
    const { service, requests } = setup({
      recommended: [{ id: 'alpha', music: false, video: true }],
      definitions: { alpha: defA.replace('Movies/HD', 'Audio/MP3') },
      routes: [alphaUp]
    })
    expect(await service.search({ media: 'music', text: 'daft punk' })).toEqual([])
    expect(requests).toEqual([])
  })
})

describe('which sites a search asks', () => {
  const beta: Route = { match: /beta\d\.test/, handle: () => ok(hit('Dune 2024 720p', HASH_B, 9)) }
  const both = { definitions: { alpha: defA, beta: defA.replace(/alpha/g, 'beta').replace('Alpha', 'Beta') }, routes: [alphaUp, beta] }
  const betaForFilms: BackupSite[] = [{ id: 'beta', name: 'Beta', media: ['movie'] }]
  const film = { media: 'movie', text: 'dune' } as const
  const ids = async (found: Promise<{ definitionId: string }[]>) => (await found).map((r) => r.definitionId)

  it('leaves a backup site out until it is called on, then asks it alone', async () => {
    const { service } = setup({ recommended: ['alpha'], backups: betaForFilms, ...both })
    expect(await ids(service.search(film))).toEqual(['alpha'])
    expect(await ids(service.search(film, { backups: true }))).toEqual(['beta'])
  })

  it('a site is a backup only for the media the file says', async () => {
    const { service } = setup({ recommended: ['alpha', 'beta'], backups: [{ id: 'beta', name: 'Beta', media: ['tv'] }], ...both })
    expect((await ids(service.search(film))).sort()).toEqual(['alpha', 'beta'])
    expect(await ids(service.search(film, { backups: true }))).toEqual([])
  })

  it('with only backup sites on, the plain search asks them, and calling on them asks nothing more', async () => {
    const { service, requests } = setup({ recommended: ['beta'], backups: betaForFilms, ...both })
    expect(await ids(service.search(film))).toEqual(['beta'])
    const before = requests.length
    expect(await ids(service.search(film, { backups: true }))).toEqual([])
    expect(requests).toHaveLength(before)
  })

  it('asks the backups in the plain search while every other site is switched off after failing', async () => {
    const { service } = setup({ recommended: ['alpha'], backups: betaForFilms, definitions: both.definitions, routes: [{ match: /alpha\d\.test/, handle: down() }, beta] })
    for (let round = 0; round < 3; round++) expect(await ids(service.search(film))).toEqual([])
    expect(await ids(service.search(film))).toEqual(['beta'])
  })

  it('a site asked for by name is asked whatever its role', async () => {
    const { service } = setup({ recommended: ['alpha'], backups: betaForFilms, ...both })
    expect(await ids(service.search(film, { site: 'Beta' }))).toEqual(['beta'])
  })

  it('never asks ExT for music', async () => {
    const { service, requests } = setup({ recommended: [], backups: [{ id: 'ext', name: 'ExT', media: ['movie', 'tv', 'book', 'audiobook'] }] })
    expect(await service.search({ media: 'music', text: 'daft punk' })).toEqual([])
    expect(requests).toEqual([])
  })
})

describe('search deadline', () => {
  const hang = (): Handler => () => new Promise<HttpResponse>(() => {})
  const betaMovie = defBeta.replace('TV/HD', 'Movies/HD')
  const q = { media: 'movie', text: 'dune' } as const

  it('answers with the sites that answered when one is slow, and does not wait for it', async () => {
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: betaMovie },
      siteDeadlineMs: 60,
      routes: [
        { match: /alpha\d\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) },
        { match: /beta\d\.test/, handle: hang() }
      ]
    })
    const started = Date.now()
    const out = await service.search(q)
    expect(out.map((r) => r.definitionId)).toEqual(['alpha'])
    expect(Date.now() - started).toBeLessThan(2000)
  })

  it('asks the sites at the same time: a slow site does not hold the others back', async () => {
    const askedAt: Record<string, number> = {}
    const started = Date.now()
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: betaMovie },
      siteDeadlineMs: 400,
      routes: [
        { match: /alpha\d\.test/, handle: () => ((askedAt.alpha = Date.now() - started), new Promise<HttpResponse>(() => {})) },
        { match: /beta\d\.test/, handle: () => ((askedAt.beta = Date.now() - started), ok(hit('Dune', HASH_B, 5))) }
      ]
    })
    await service.search(q)
    // alpha comes first in the list and never answers, yet beta was asked at once, not after alpha's 400 ms
    expect(askedAt.beta).toBeLessThan(200)
  })

  it('a slow site gives its rows to a later search once it answers', async () => {
    let slow = true
    const { service } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      siteDeadlineMs: 40,
      routes: [{ match: /alpha\d\.test/, handle: () => (slow ? new Promise<HttpResponse>((resolve) => setTimeout(() => resolve(ok(hit('Late', HASH_B, 1))), 120)) : ok(hit('Dune', HASH_A, 5))) }]
    })
    expect(await service.search(q)).toEqual([])
    slow = false
    // the request the first search gave up on still holds the host's one slot until it ends
    expect(await service.search(q, { deadlineAt: Date.parse('2026-10-20T12:00:00Z') + 5_000 })).toEqual([])
    await new Promise((resolve) => setTimeout(resolve, 150))
    expect(await service.search(q)).toHaveLength(1)
  })

  it('a slow site stops being asked its other addresses and details pages once its time is up', async () => {
    const { service, urls } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      siteDeadlineMs: 40,
      routes: [{ match: /alpha\d\.test/, handle: hang() }]
    })
    await service.search(q)
    expect(urls().map((u) => new URL(u).host)).toEqual(['alpha1.test'])
  })

  it('an overall deadline that has already passed asks nobody', async () => {
    const { service, requests } = setup({ recommended: ['alpha'], definitions: { alpha: defA }, routes: [alphaUp] })
    expect(await service.search(q, { deadlineAt: Date.parse('2026-10-20T12:00:00Z') })).toEqual([])
    expect(requests).toEqual([])
  })

  it('an overall deadline shorter than the site deadline wins', async () => {
    const { service } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [{ match: /alpha\d\.test/, handle: hang() }]
    })
    const started = Date.now()
    // the service clock is frozen, so 50 ms from "now" is also the budget for the timer
    expect(await service.search(q, { deadlineAt: Date.parse('2026-10-20T12:00:00Z') + 50 })).toEqual([])
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('a site that pages slowly', () => {
  const hang = (): Handler => () => new Promise<HttpResponse>(() => {})
  const q = { media: 'movie', text: 'dune' } as const
  const pages = (n: number) => Array.from({ length: n }, (_, i) => `    - path: api/page${i + 1}\n      response: {type: json}`).join('\n')
  const paged = defA.replace('    - path: api/search\n      response: {type: json}', pages(4))
  const rows = (page: number, count: number) => ({ hits: Array.from({ length: count }, (_, i) => ({ name: `Dune ${page}-${i}`, hash: `${page}${i}`.padEnd(40, 'c'), s: 5, l: 1, size: 1000 })) })
  const pageOf = (r: HttpRequest): number => Number(/page(\d)/.exec(r.url)![1])

  it('stops asking further pages once the pages so far hold enough rows', async () => {
    const { service, urls } = setup({ recommended: ['alpha'], definitions: { alpha: paged }, routes: [{ match: /alpha\d\.test/, handle: (r) => ok(rows(pageOf(r), 12)) }] })
    const out = await service.search(q)
    expect(out).toHaveLength(12)
    expect(urls()).toHaveLength(1)
  })

  it('keeps asking further pages while the rows are few', async () => {
    const { service, urls } = setup({ recommended: ['alpha'], definitions: { alpha: paged }, routes: [{ match: /alpha\d\.test/, handle: (r) => ok(rows(pageOf(r), 3)) }] })
    const out = await service.search(q)
    // 3 + 3 + 3 = 9 is still not enough, a fourth page makes 12
    expect(urls()).toHaveLength(4)
    expect(out).toHaveLength(12)
  })

  it('returns the rows of the pages it had when the deadline falls during a later page', async () => {
    const { service } = setup({
      recommended: ['alpha'],
      definitions: { alpha: paged },
      siteDeadlineMs: 60,
      routes: [{ match: /alpha\d\.test/, handle: (r) => (pageOf(r) === 1 ? ok(rows(1, 4)) : hang()(r)) }]
    })
    const out = await service.search(q)
    expect(out.map((r) => r.title)).toEqual(['Dune 1-0', 'Dune 1-1', 'Dune 1-2', 'Dune 1-3'])
  })

  it('returns the rows whose details page it had opened when the deadline falls during the others', async () => {
    let opened = 0
    const { service } = setup({
      recommended: ['1337x'],
      siteDeadlineMs: 80,
      routes: [
        { match: /1337x\.to\/(sort-)?(category-)?search/, handle: () => ok(fixture('indexers', '1337x-search.html')) },
        { match: /1337x\.to\/torrent\//, handle: (r) => (++opened === 1 ? ok(fixture('indexers', '1337x-details.html')) : hang()(r)) }
      ]
    })
    const out = await service.search({ media: 'movie', text: 'Dune Part Two' })
    expect(opened).toBeGreaterThan(1)
    expect(out).toHaveLength(1)
    expect(out[0]!.magnet ?? out[0]!.torrentUrl).toBeTruthy()
  })
})

describe('details pages', () => {
  const routes = (): Route[] => [
    { match: /1337x\.to\/(sort-)?(category-)?search/, handle: () => ok(fixture('indexers', '1337x-search.html')) },
    { match: /1337x\.to\/torrent\//, handle: () => ok(fixture('indexers', '1337x-details.html')) }
  ]
  const torrentPages = (urls: () => string[]) => urls().filter((u) => u.includes('/torrent/')).length

  it('are not opened for results the caller would drop anyway', async () => {
    const all = setup({ recommended: ['1337x'], routes: routes() })
    const everything = await all.service.search({ media: 'movie', text: 'Dune Part Two' })
    const opened = torrentPages(all.urls)
    expect(opened).toBeGreaterThan(1)

    const some = setup({ recommended: ['1337x'], routes: routes() })
    const out = await some.service.search({ media: 'movie', text: 'Dune Part Two' }, { accept: (title) => /2160p/.test(title) })
    expect(torrentPages(some.urls)).toBe(1)
    expect(out).toHaveLength(1)
    expect(out[0]!.title).toMatch(/2160p/)
    expect(everything.length).toBeGreaterThan(out.length)
  })

  it('are opened once per row when the site’s result pages overlap', async () => {
    const { service, urls } = setup({ recommended: ['1337x'], routes: routes() })
    const out = await service.search({ media: 'movie', text: 'Dune Part Two' })
    // the fixture answers every page with the same rows
    const pages = urls().filter((u) => u.includes('/torrent/'))
    expect(new Set(pages).size).toBe(pages.length)
    expect(out).toHaveLength(new Set(out.map((r) => r.title)).size)
  })

  it('1337x rows carry the size its list page shows next to the seeders', async () => {
    const { service } = setup({ recommended: ['1337x'], routes: routes() })
    const out = await service.search({ media: 'movie', text: 'Dune Part Two' })
    expect(out.length).toBeGreaterThan(0)
    expect(out.every((r) => typeof r.sizeBytes === 'number' && r.sizeBytes > 0)).toBe(true)
    expect(out.find((r) => /1080p/.test(r.title))?.sizeBytes).toBe(Math.round(4.5 * 1024 ** 3))
  })
})

describe('what a copy speaks, read from its pages', () => {
  const torrentPages = (urls: () => string[]) => urls().filter((u) => u.includes('/torrent/')).length

  it('1337x: the details page opened for the link tells it, with no extra request', async () => {
    const routes = (): Route[] => [
      { match: /1337x\.to\/(sort-)?(category-)?search/, handle: () => ok(fixture('indexers', '1337x-search.html')) },
      { match: /1337x\.to\/torrent\//, handle: () => ok(fixture('indexers', '1337x-details-japanese.html')) }
    ]
    const plain = setup({ recommended: ['1337x'], routes: routes() })
    const before = await plain.service.search({ media: 'movie', text: 'Dune Part Two' })
    expect(before.every((r) => r.audioLanguages === undefined)).toBe(true)

    const reading = setup({ recommended: ['1337x'], routes: routes() })
    const out = await reading.service.search({ media: 'movie', text: 'Dune Part Two' }, { audioFromPages: 'opened' })
    expect(torrentPages(reading.urls)).toBe(torrentPages(plain.urls))
    expect(out.length).toBeGreaterThan(0)
    expect(out.every((r) => r.audioLanguages?.join() === 'ja')).toBe(true)
  })

  describe('YTS film page', () => {
    const routes = (pages: { n: number }): Route[] => [
      { match: /movies-api\.accel\.li\/api\/v2\/list_movies\.json/, handle: () => ok(fixture('indexers', 'yts-search-bojack.json')) },
      {
        match: /yts\.gg\/movies\//,
        handle: () => {
          pages.n++
          return ok(fixture('indexers', 'yts-movie-bojack.html'))
        }
      }
    ]
    const q = { media: 'movie', text: 'Dragon Ball Z Bojack Unbound 1993', imdbId: 'tt0142238' } as const

    it('one request for the film tells each copy’s language, by its quality and kind', async () => {
      const pages = { n: 0 }
      const { service } = setup({ recommended: ['yts'], routes: routes(pages) })
      const out = await service.search(q, { audioFromPages: 'all' })
      expect(pages.n).toBe(1)
      expect(out.map((r) => [r.title, r.audioLanguages])).toEqual(
        expect.arrayContaining([
          ['Dragon Ball Z Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu (1993) 1080p BRRip 5.1 x264 -YTS', ['en']],
          ['Dragon Ball Z Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu (1993) 720p BRRip x264 -YTS', ['en']]
        ])
      )
    })

    it('is not asked unless the search wants it, and is asked once for the same film', async () => {
      const pages = { n: 0 }
      const { service } = setup({ recommended: ['yts'], routes: routes(pages) })
      await service.search(q)
      await service.search(q, { audioFromPages: 'opened' })
      expect(pages.n).toBe(0)
      await service.search(q, { audioFromPages: 'all' })
      const again = await service.search(q, { audioFromPages: 'all' })
      expect(pages.n).toBe(1)
      expect(again.every((r) => r.audioLanguages?.[0] === 'en')).toBe(true)
    })

    it('a second-wave search leaves YTS out: it asks by IMDb id and would answer the same', async () => {
      const pages = { n: 0 }
      const { service, urls } = setup({ recommended: ['yts'], routes: routes(pages) })
      expect(await service.search(q, { textSitesOnly: true })).toEqual([])
      expect(urls()).toEqual([])
    })

    describe('when the search was answered for a mirror', () => {
      const languagesOf = (out: { title: string; audioLanguages?: string[] }[]) => out.map((r) => r.audioLanguages)
      const checkPage: Handler = () => ({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: encode('<title>Just a moment...</title>') })
      // yts.gg answered before, two days ago: the next search tries the first mirror never asked (yts.ninjaproxy1.com).
      const onMirror = (routes: Route[]) => {
        const some = setup({ recommended: ['yts'], routes })
        const health = createHealthStore(some.db)
        health.save('yts', { ...freshHealth(), workingUrl: 'https://yts.gg/', addresses: { 'https://yts.gg/': { ms: 200, challenged: false, failures: 0, triedAt: '2026-10-18T12:00:00.000Z' } } })
        return some
      }
      const api: Route = { match: /movies-api\.accel\.li\/api\/v2\/list_movies\.json/, handle: () => ok(fixture('indexers', 'yts-search-bojack.json')) }

      it('reads the film page on the main address, not on a mirror behind a check', async () => {
        const some = onMirror([api, { match: /yts\.gg\/movies\//, handle: () => ok(fixture('indexers', 'yts-movie-bojack.html')) }, { match: /ninjaproxy1\.com\/movies\//, handle: checkPage }])
        const out = await some.service.search(q, { audioFromPages: 'all' })
        expect(out.map((r) => r.torrentUrl)).toEqual(expect.arrayContaining([expect.stringContaining('yts.ninjaproxy1.com')]))
        expect(languagesOf(out)).toEqual([['en'], ['en']])
        expect(some.urls().filter((u) => u.includes('/movies/'))).toEqual([expect.stringMatching(/^https:\/\/yts\.gg\/movies\//)])
      })

      it('falls back to the mirror when the main address does not answer', async () => {
        const some = onMirror([
          api,
          { match: /yts\.gg\/movies\//, handle: () => ({ status: 503, headers: {}, body: encode('down') }) },
          { match: /ninjaproxy1\.com\/movies\//, handle: () => ok(fixture('indexers', 'yts-movie-bojack.html')) }
        ])
        expect(languagesOf(await some.service.search(q, { audioFromPages: 'all' }))).toEqual([['en'], ['en']])
      })

      it('read nowhere: the copies stay "unknown" and are still listed', async () => {
        const some = onMirror([api, { match: /yts\.gg\/movies\//, handle: checkPage }, { match: /ninjaproxy1\.com\/movies\//, handle: checkPage }])
        expect(languagesOf(await some.service.search(q, { audioFromPages: 'all' }))).toEqual([undefined, undefined])
      })
    })
  })
})

describe('details pages are opened only for the rows worth it', () => {
  // A 1337x list page of `seeders.length` rows: title, size, seeders, leechers, uploader and date all come with the list.
  const listOf = (seeders: number[]): string =>
    `<table><tbody>${seeders
      .map(
        (s, i) => `<tr><td class="coll-1 name"><a href="/sub/42/0/"></a><a href="/torrent/${100 + i}/Dune-Part-Two-2024-1080p-WEB-DL-G${i}/">Dune Part Two 2024 1080p WEB-DL-G${i}</a></td>
<td class="coll-2 seeds">${s}</td><td class="coll-3 leeches">${i}</td><td class="coll-date">7am Sep. 14th</td><td class="coll-4 size mob-uploader">${i + 1}.0 GB<span class="seeds">1</span></td><td class="coll-5 uploader"><a href="/user/u${i}/">u${i}</a></td></tr>`
      )
      .join('')}</tbody></table>`
  const hashOf = (id: string): string => Number(id).toString(16).padStart(40, '0')
  const details: Handler = (r) => ok(`<ul><li><a href="magnet:?xt=urn:btih:${hashOf(/torrent\/(\d+)\//.exec(r.url)![1]!)}&dn=x">Magnet</a></li></ul>`)
  const routes = (seeders: number[]): Route[] => [
    { match: /1337x\.to\/(sort-)?(category-)?search/, handle: () => ok(listOf(seeders)) },
    { match: /1337x\.to\/torrent\//, handle: details }
  ]
  const opened = (urls: () => string[]): number[] => urls().filter((u) => u.includes('/torrent/')).map((u) => Number(/torrent\/(\d+)\//.exec(u)![1]))
  const q = { media: 'movie', text: 'Dune Part Two' } as const
  // 14 rows, best seeded not first: row i has seeders 5 + (i * 7) % 14 * 10
  const seeders = Array.from({ length: 14 }, (_, i) => 5 + ((i * 7) % 14) * 10)

  it('asks for one list page and opens no more than the cap, taking the best seeded rows', async () => {
    const some = setup({ recommended: ['1337x'], routes: routes(seeders) })
    const out = await some.service.search(q)
    const best = seeders.map((s, i) => ({ s, id: 100 + i })).sort((a, b) => b.s - a.s).slice(0, DETAIL_PAGES_PER_SITE).map((r) => r.id)
    expect(some.urls().filter((u) => u.includes('search'))).toHaveLength(1)
    expect(opened(some.urls).sort()).toEqual([...best].sort())
    expect(opened(some.urls)).toHaveLength(DETAIL_PAGES_PER_SITE)
    expect(out).toHaveLength(DETAIL_PAGES_PER_SITE)
  })

  it('ranks from the list: rows come best seeded first with the size, seeders, leechers and date the list gave', async () => {
    const some = setup({ recommended: ['1337x'], routes: routes(seeders) })
    const out = await some.service.search(q)
    const counts = out.map((r) => r.seeders ?? 0)
    expect(counts).toEqual([...counts].sort((a, b) => b - a))
    const top = out[0]!
    const i = Number(/G(\d+)$/.exec(top.title)![1])
    expect(top).toMatchObject({ seeders: seeders[i], leechers: i, sizeBytes: (i + 1) * 1024 ** 3 })
    expect(top.publishedAt).toBeTruthy()
  })

  it('still hands over the magnet of each row it opened, taken from that row’s own page', async () => {
    const some = setup({ recommended: ['1337x'], routes: routes(seeders) })
    const out = await some.service.search(q)
    for (const r of out) {
      const i = Number(/G(\d+)$/.exec(r.title)![1])
      expect(r.magnet).toContain(`btih:${hashOf(String(100 + i))}`)
      expect(r.infohash).toBe(hashOf(String(100 + i)))
    }
  })

  it('opens fewer pages when the caller accepts fewer titles, and none when it accepts none', async () => {
    const some = setup({ recommended: ['1337x'], routes: routes(seeders) })
    const three = await some.service.search(q, { accept: (t) => /G(0|1|2)$/.test(t) })
    expect(opened(some.urls).sort()).toEqual([100, 101, 102])
    expect(three).toHaveLength(3)
    const none = setup({ recommended: ['1337x'], routes: routes(seeders) })
    expect(await none.service.search(q, { accept: () => false })).toEqual([])
    expect(opened(none.urls)).toEqual([])
  })

  it('asks for a second list page only when the first holds too few rows', async () => {
    const few = setup({ recommended: ['1337x'], routes: routes([50, 40, 30]) })
    await few.service.search(q)
    expect(few.urls().filter((u) => u.includes('search'))).toHaveLength(4)
    expect(opened(few.urls)).toHaveLength(3)
  })
})

describe('sites waiting for a check, and asking one site', () => {
  const challenge = (): Handler => () => ({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: encode('<title>Just a moment...</title>') })
  const betaMovie = defBeta.replace('TV/HD', 'Movies/HD')
  const q = { media: 'movie', text: 'dune' } as const

  it('names a site whose check window is on screen, and no other left-out site', async () => {
    const reasons: Record<string, 'shown' | 'busy'> = { alpha: 'shown', beta: 'busy' }
    const cloudflare: CloudflareSolver = { clearance: (_url, site) => Promise.reject(new CheckNeededError(site, reasons[site.toLowerCase()]!)), refused: () => {} }
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: betaMovie },
      cloudflare,
      routes: [{ match: /(alpha|beta)\d\.test/, handle: challenge() }]
    })
    const waiting: string[] = []
    expect(await service.search(q, { onWaiting: (site) => waiting.push(site) })).toEqual([])
    expect(waiting).toEqual(['Alpha'])
  })

  it('names the sites it really asks, as the check window does, then says how each share ended: left out for a check is not an answer', async () => {
    const cloudflare: CloudflareSolver = {
      clearance: (_url, site) => (site === 'Alpha' ? Promise.reject(new CheckNeededError(site, 'shown')) : Promise.resolve({ cookies: '', userAgent: 'ua', expiresAt: '2099-01-01T00:00:00Z' })),
      refused: () => {}
    }
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: betaMovie },
      cloudflare,
      routes: [{ match: /(alpha|beta)\d\.test/, handle: challenge() }]
    })
    const asked: string[][] = []
    const over: [string, string][] = []
    await service.search(q, { onSites: (names) => asked.push(names), onSiteOver: (name, outcome) => over.push([name, outcome]) })
    expect(asked).toEqual([['Alpha', 'Beta']])
    expect(over.sort()).toEqual([
      ['Alpha', 'check'],
      ['Beta', 'answered']
    ])
  })

  it('a site that carries no such media is no part of the count; one that fails is over as answered', async () => {
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: defBeta },
      routes: [{ match: /alpha\d\.test/, handle: () => ({ status: 500, headers: {}, body: encode('') }) }]
    })
    const asked: string[][] = []
    const over: [string, string][] = []
    await service.search(q, { onSites: (names) => asked.push(names), onSiteOver: (name, outcome) => over.push([name, outcome]) })
    // beta lists TV only: a movie search does not ask it
    expect(asked).toEqual([['Alpha']])
    expect(over).toEqual([['Alpha', 'answered']])
  })

  it('says when a site answered with no copy at all, apart from one that brought copies', async () => {
    const { service } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: betaMovie },
      routes: [
        { match: /alpha\d\.test/, handle: () => ok({ hits: [] }) },
        { match: /beta\d\.test/, handle: () => ok(hit('Dune B', HASH_B, 5)) }
      ]
    })
    const over: [string, string][] = []
    await service.search(q, { onSiteOver: (name, outcome) => over.push([name, outcome]) })
    expect(over.sort()).toEqual([
      ['Alpha', 'empty'],
      ['Beta', 'answered']
    ])
  })

  it('asks only the named site, by the name the person sees or the definition has', async () => {
    const { service, urls } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: betaMovie },
      routes: [
        { match: /alpha\d\.test/, handle: () => ok(hit('Dune A', HASH_A, 5)) },
        { match: /beta\d\.test/, handle: () => ok(hit('Dune B', HASH_B, 5)) }
      ]
    })
    expect((await service.search(q, { site: 'beta' })).map((r) => r.title)).toEqual(['Dune B'])
    expect(urls().every((u) => u.includes('beta'))).toBe(true)
    expect(await service.search(q, { site: 'No such site' })).toEqual([])
  })
})

describe('search and Cloudflare checks', () => {
  const challenge = (): Handler => () => ({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: encode('<title>Just a moment...</title>') })
  const q = { media: 'movie', text: 'dune' } as const

  it('leaves a site out that waits on a person, without failing, without trying its other addresses, and without counting it as broken', async () => {
    const asked: string[] = []
    const cloudflare: CloudflareSolver = {
      clearance: (url, site) => {
        asked.push(`${site} ${new URL(url).host}`)
        return Promise.reject(new CheckNeededError(site, 'busy'))
      },
      refused: () => {}
    }
    const { service, urls, db } = setup({
      recommended: ['alpha', 'beta'],
      definitions: { alpha: defA, beta: defBeta.replace('TV/HD', 'Movies/HD') },
      cloudflare,
      routes: [
        { match: /alpha\d\.test/, handle: challenge() },
        { match: /beta\d\.test/, handle: () => ok(hit('Dune', HASH_B, 9)) }
      ]
    })
    // many rounds: a site that only waits on a check must never be switched off
    for (let round = 0; round < 5; round++) {
      const out = await service.search(q)
      expect(out.map((r) => r.definitionId)).toEqual(['beta'])
    }
    // the check window is only ever asked for the first address; the one look at the second (a trial, never a window) is not a failover
    expect(asked.length).toBeGreaterThanOrEqual(5)
    expect(asked.every((a) => a.endsWith('alpha1.test'))).toBe(true)
    expect(urls().filter((u) => u.includes('alpha2.test'))).toHaveLength(1)
    expect(db.prepare("SELECT consecutive_failures, disabled_until FROM indexer_health WHERE definition_id = 'alpha'").all()).toEqual([{ consecutive_failures: 0, disabled_until: null }])
  })

  it('asks a site with several search paths only once when its check is pending', async () => {
    const twoPaths = defA.replace('    - path: api/search\n      response: {type: json}', '    - path: api/search\n      response: {type: json}\n    - path: api/more\n      response: {type: json}')
    expect(twoPaths).not.toBe(defA)
    const cloudflare: CloudflareSolver = { clearance: (_url, site) => Promise.reject(new CheckNeededError(site, 'shown')), refused: () => {} }
    const { service, urls } = setup({ recommended: ['alpha'], definitions: { alpha: twoPaths }, cloudflare, routes: [{ match: /alpha\d\.test/, handle: challenge() }] })
    expect(await service.search(q)).toEqual([])
    expect(urls()).toHaveLength(1)
  })

  it('takes the site in once its check has been passed', async () => {
    let passed = false
    const cloudflare: CloudflareSolver = {
      clearance: (_url, site) => (passed ? Promise.resolve({ cookies: 'cf_clearance=x', userAgent: 'UA', expiresAt: '2030-01-01T00:00:00Z' }) : Promise.reject(new CheckNeededError(site, 'busy'))),
      refused: () => {}
    }
    const { service } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      cloudflare,
      routes: [{ match: /alpha\d\.test/, handle: (r) => (r.headers?.cookie?.includes('cf_clearance') ? ok(hit('Dune', HASH_A, 5)) : challenge()(r)) }]
    })
    expect(await service.search(q)).toEqual([])
    passed = true
    expect(await service.search(q)).toHaveLength(1)
  })

  it('a check that is still pending when the time is up does not hold the search', async () => {
    const cloudflare: CloudflareSolver = { clearance: () => new Promise(() => {}), refused: () => {} }
    const { service } = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      cloudflare,
      siteDeadlineMs: 50,
      routes: [{ match: /alpha\d\.test/, handle: challenge() }]
    })
    const started = Date.now()
    expect(await service.search(q)).toEqual([])
    expect(Date.now() - started).toBeLessThan(2000)
  })
})

describe('search across sites and accounts', () => {
  it('uses only enabled accounts when the recommended set is switched off', async () => {
    const { service, requests } = setup({ useRecommended: false, recommended: ['alpha'], definitions: { alpha: defA }, routes: [alphaUp] })
    expect(await service.search({ media: 'movie', text: 'dune' })).toEqual([])
    expect(requests).toEqual([])
  })

  it('searches Knaben natively and merges with other sites', async () => {
    const { service } = setup({
      recommended: ['alpha', 'knaben'],
      definitions: { alpha: defA },
      routes: [alphaUp, { match: /api\.knaben\.org/, handle: () => ok(JSON.parse(fixture('indexers', 'knaben-search.json'))) }]
    })
    const out = await service.search({ media: 'movie', text: 'dune' })
    expect(new Set(out.map((r) => r.definitionId))).toEqual(new Set(['alpha', 'knaben']))
    expect(out).toHaveLength(7)
  })

  it('reads a bundled site end to end, opening details pages only for rows that need one', async () => {
    const { service, urls } = setup({
      recommended: ['1337x'],
      routes: [
        { match: /1337x\.to\/(sort-)?(category-)?search/, handle: () => ok(fixture('indexers', '1337x-search.html')) },
        { match: /1337x\.to\/torrent\//, handle: () => ok(fixture('indexers', '1337x-details.html')) }
      ]
    })
    const out = await service.search({ media: 'movie', text: 'Dune Part Two' })
    expect(out.length).toBeGreaterThan(0)
    for (const r of out) {
      expect(r.definitionId).toBe('1337x')
      expect(r.magnet ?? r.torrentUrl ?? r.infohash).toBeTruthy()
    }
    expect(out.every((r) => /^Dune/.test(r.title))).toBe(true)
    expect(urls().some((u) => u.includes('/torrent/'))).toBe(true)
  })

  it('logs in nowhere for public sites and sends the account fields to API-key sites', async () => {
    const { service, requests } = setup({
      useRecommended: false,
      routes: [{ match: /c411\.org/, handle: () => ok(fixture('indexers', 'c411-search.xml')) }]
    })
    await service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'my-key' }, enabled: true })
    const out = await service.search({ media: 'movie', text: 'Dune Part Two', imdbId: 'tt15239678' })
    expect(requests[0]!.url).toContain('apikey=my-key')
    expect(out.length).toBeGreaterThan(0)
    expect(out.every((r) => r.private && r.definitionId === 'c411')).toBe(true)
  })
})

describe('sites the user picks', () => {
  // "52bt" is an open site of the shipped catalogue that is not in the recommended set; the test gives it the definition of defA.
  const picked = { '52bt': defA }
  const answers: Route = { match: /alpha\d\.test\/api\/search/, handle: () => ok(hit('Dune 2024 1080p', HASH_A, 50)) }
  const challenge: HttpResponse = { status: 403, headers: { 'cf-mitigated': 'challenge' }, body: encode('Just a moment...') }

  it('an open site is added without any check and then searched, alone when the recommended set is off', async () => {
    const { service, requests } = setup({ useRecommended: false, definitions: picked, routes: [answers] })
    const account = await service.saveAccount({ definitionId: '52bt', credentials: {}, enabled: true })
    expect(account).toMatchObject({ definitionId: '52bt', private: false })
    expect(requests).toEqual([])
    const out = await service.search({ media: 'movie', text: 'dune' })
    expect(out.map((r) => r.definitionId)).toEqual(['52bt'])
  })

  it('self-heals like a recommended site: next address on failure, remembered, three failed rounds switch it off', async () => {
    const { service, urls, advance } = setup({
      useRecommended: false,
      definitions: picked,
      routes: [
        { match: /alpha1\.test/, handle: down() },
        { match: /alpha2\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) }
      ]
    })
    await service.saveAccount({ definitionId: '52bt', credentials: {}, enabled: true })
    expect(await service.search({ media: 'movie', text: 'dune' })).toHaveLength(1)
    expect(urls().map((u) => new URL(u).host)).toEqual(['alpha1.test', 'alpha2.test'])
    await service.search({ media: 'movie', text: 'dune' })
    expect(urls().slice(2).map((u) => new URL(u).host)).toEqual(['alpha2.test'])
    advance(0)
  })

  it('goes through the Cloudflare window like a recommended site', async () => {
    const asked: string[] = []
    const cloudflare: CloudflareSolver = {
      clearance: (url) => {
        asked.push(url)
        return Promise.resolve({ cookies: 'cf_clearance=ok', userAgent: 'UA', expiresAt: '2026-10-21T00:00:00Z' })
      },
      refused: () => {}
    }
    const { service, requests } = setup({
      useRecommended: false,
      definitions: picked,
      cloudflare,
      routes: [{ match: /alpha\d\.test/, handle: (request) => (request.headers?.cookie?.includes('cf_clearance') ? ok(hit('Dune', HASH_A, 5)) : challenge) }]
    })
    await service.saveAccount({ definitionId: '52bt', credentials: {}, enabled: true })
    const out = await service.search({ media: 'movie', text: 'dune' })
    expect(out).toHaveLength(1)
    expect(asked).toHaveLength(1)
    expect(requests.length).toBeGreaterThanOrEqual(2)
  })

  it('a site that needs an account is added only when its check passes, and nothing is saved when the site refuses', async () => {
    const refuse: Route = { match: /c411\.org/, handle: () => ({ status: 401, headers: {}, body: encode('401 Unauthorized, check your credentials') }) }
    const refused = setup({ useRecommended: false, routes: [refuse] })
    await expect(refused.service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'wrong' }, enabled: true })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(refused.service.accounts()).toEqual([])
    expect(refused.settings.siteSecret('c411')).toBeNull()

    const accepted = setup({ useRecommended: false, routes: [c411Answers] })
    expect(await accepted.service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'right' }, enabled: true })).toMatchObject({ definitionId: 'c411', private: true })
    expect(accepted.requests[0]!.url).toContain('apikey=right')
  })

  it('a Cloudflare check that needs a person is not "wrong details": nothing is saved and the person is asked to pass it', async () => {
    const cloudflare: CloudflareSolver = { clearance: (_url, site) => Promise.reject(new CheckNeededError(site, 'shown')), refused: () => {} }
    const { service } = setup({ useRecommended: false, cloudflare, routes: [{ match: /c411\.org/, handle: () => challenge }] })
    await expect(service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'k' }, enabled: true })).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
    expect(service.accounts()).toEqual([])
  })

  it('a site that is down at check time is not added either', async () => {
    const { service } = setup({ useRecommended: false, routes: [{ match: /c411\.org/, handle: down() }] })
    await expect(service.saveAccount({ definitionId: 'c411', credentials: { apikey: 'k' }, enabled: true })).rejects.toThrow()
    expect(service.accounts()).toEqual([])
  })

  it('refuses a site whose definition the engine cannot run, saving nothing', async () => {
    const broken = defA.replace('type: public', 'type: public\nlogin:\n  method: oauth')
    const { service, requests } = setup({ useRecommended: false, definitions: { '52bt': broken } })
    await expect(service.saveAccount({ definitionId: '52bt', credentials: {}, enabled: true })).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    expect(service.accounts()).toEqual([])
    expect(requests).toEqual([])
  })

  it('searches Knaben when picked on its own, and nothing else', async () => {
    const { service, urls } = setup({
      useRecommended: false,
      routes: [{ match: /api\.knaben\.org/, handle: () => ok(JSON.parse(fixture('indexers', 'knaben-search.json'))) }]
    })
    await service.saveAccount({ definitionId: 'knaben', credentials: {}, enabled: true })
    const out = await service.search({ media: 'movie', text: 'dune' })
    expect(new Set(out.map((r) => r.definitionId))).toEqual(new Set(['knaben']))
    expect(urls().every((u) => u.includes('knaben'))).toBe(true)
  })
})

describe('choosing the address of a site', () => {
  const q = { media: 'movie', text: 'dune' } as const
  const hosts = (urls: () => string[]) => urls().map((u) => new URL(u).host.replace('.test', ''))
  const DAY = 24 * 3_600_000
  const hang = (): Handler => () => new Promise<HttpResponse>(() => {})
  const challenge = (): Handler => () => ({ status: 403, headers: { 'cf-mitigated': 'challenge' }, body: encode('<title>Just a moment...</title>') })

  /** Answers after `ms` of the service's clock; `box.advance` is set once the service exists. */
  function after(box: { advance: (ms: number) => void }, ms: number, answer: Handler = () => ok(hit('Dune 2024 1080p', HASH_A, 50))): Handler {
    return (request) => {
      box.advance(ms)
      return answer(request)
    }
  }

  it('moves to the faster address: a first look at the other one, then it stays there', async () => {
    const box = { advance: (_ms: number) => {} }
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [
        { match: /alpha1\.test/, handle: after(box, 1500) },
        { match: /alpha2\.test/, handle: after(box, 60) }
      ]
    })
    box.advance = some.advance
    for (let i = 0; i < 4; i++) {
      expect(await some.service.search(q)).toHaveLength(1)
      // the pause between searches: no further trial of any address for an hour
      some.advance(1000)
    }
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha2', 'alpha2'])
  })

  it('stays on the address that works while the other is not clearly faster', async () => {
    const box = { advance: (_ms: number) => {} }
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [
        { match: /alpha1\.test/, handle: after(box, 300) },
        { match: /alpha2\.test/, handle: after(box, 200) }
      ]
    })
    box.advance = some.advance
    for (let i = 0; i < 3; i++) await some.service.search(q)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha1'])
  })

  it('falls over within the same search when an address fails, and asks the other first next time', async () => {
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [
        { match: /alpha1\.test/, handle: down() },
        { match: /alpha2\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) }
      ]
    })
    expect(await some.service.search(q)).toHaveLength(1)
    expect(await some.service.search(q)).toHaveLength(1)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha2'])
  })

  it('falls over within the same search when an address does not answer in time', async () => {
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      firstAnswerMs: 40,
      routes: [
        { match: /alpha1\.test/, handle: hang() },
        { match: /alpha2\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) }
      ]
    })
    expect(await some.service.search(q)).toHaveLength(1)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2'])
    // the slow one is now behind the one that answered, and the site is not counted as broken
    expect(await some.service.search(q)).toHaveLength(1)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha2'])
    expect(some.db.prepare("SELECT consecutive_failures FROM indexer_health WHERE definition_id = 'alpha'").get()).toEqual({ consecutive_failures: 0 })
  })

  it('does not give up on the last address because it is slow: it gets the whole time', async () => {
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      firstAnswerMs: 20,
      routes: [
        { match: /alpha1\.test/, handle: down() },
        { match: /alpha2\.test/, handle: () => new Promise<HttpResponse>((resolve) => setTimeout(() => resolve(ok(hit('Dune', HASH_A, 5))), 80)) }
      ]
    })
    expect(await some.service.search(q)).toHaveLength(1)
  })

  it('waits for a slow address whose check was passed rather than opening the check of another address', async () => {
    const asked: string[] = []
    const cloudflare: CloudflareSolver = {
      clearance: (url) => (asked.push(new URL(url).host), Promise.resolve({ cookies: 'cf_clearance=ok', userAgent: 'UA', expiresAt: '2099-01-01T00:00:00Z' })),
      refused: () => {}
    }
    let slow = false
    const results = ok(hit('Dune 2024 1080p', HASH_A, 50))
    // Real time: the first-answer limit is a real timer in the service (as in the test above).
    const late = (): Promise<HttpResponse> => {
      const { promise, resolve } = Promise.withResolvers<HttpResponse>()
      setTimeout(() => resolve(results), 120)
      return promise
    }
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      cloudflare,
      firstAnswerMs: 40,
      routes: [
        { match: /alpha1\.test/, handle: (r) => (!r.headers?.cookie?.includes('cf_clearance') ? challenge()(r) : slow ? late() : results) },
        { match: /alpha2\.test/, handle: challenge() }
      ]
    })
    await some.service.search(q) // alpha1: the check is passed
    await some.service.search(q) // the first look at alpha2: behind a check as well, and a look never opens one
    slow = true
    expect(await some.service.search(q)).toHaveLength(1)
    expect(asked).toEqual(['alpha1.test', 'alpha1.test', 'alpha1.test'])
  })

  it('a check page is an answer: its window is not cut short by the first-answer limit, and no other address opens its own', async () => {
    const asked: string[] = []
    const cloudflare: CloudflareSolver = {
      clearance: (url) => {
        asked.push(new URL(url).host)
        // Real time: the first-answer limit is a real timer in the service; the window outlasts it, then finds the check cannot be passed.
        const { promise, reject } = Promise.withResolvers<never>()
        setTimeout(() => reject(new CheckNeededError('Alpha', 'unpassable')), 120)
        return promise
      },
      refused: () => {}
    }
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      cloudflare,
      firstAnswerMs: 40,
      routes: [
        { match: /alpha1\.test/, handle: challenge() },
        { match: /alpha2\.test/, handle: challenge() }
      ]
    })
    expect(await some.service.search(q)).toEqual([])
    expect(asked).toEqual(['alpha1.test'])
    expect(hosts(some.urls)).toEqual(['alpha1'])
  })

  it('looks again after a day at an address that failed, and goes back to it once it is fast again', async () => {
    const box = { advance: (_ms: number) => {} }
    let up = false
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [
        { match: /alpha1\.test/, handle: (r) => (up ? after(box, 80)(r) : down()(r)) },
        { match: /alpha2\.test/, handle: after(box, 1200) }
      ]
    })
    box.advance = some.advance
    await some.service.search(q) // alpha1 down, alpha2 answers
    some.advance(2 * 3_600_000)
    await some.service.search(q) // alpha2 first; the failed one is not asked in a burst or within the day
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha2'])
    up = true
    some.advance(DAY)
    await some.service.search(q) // one look at alpha1, which has recovered: it is back in front
    await some.service.search(q) // alpha2 has not been looked at for a day either: one look, then no more
    await some.service.search(q)
    await some.service.search(q)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha2', 'alpha1', 'alpha2', 'alpha1', 'alpha1'])
  })

  it('a look at an address that is still down costs one request, then it is left alone for another day', async () => {
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      routes: [
        { match: /alpha1\.test/, handle: down() },
        { match: /alpha2\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) }
      ]
    })
    await some.service.search(q)
    some.advance(2 * DAY)
    expect(await some.service.search(q)).toHaveLength(1)
    some.advance(1000)
    await some.service.search(q)
    await some.service.search(q)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha1', 'alpha2', 'alpha2', 'alpha2'])
  })

  it('prefers a clean address to one behind a Cloudflare check, found by looking once without opening the check window', async () => {
    let windows = 0
    const cloudflare: CloudflareSolver = {
      clearance: () => {
        windows++
        return Promise.resolve({ cookies: 'cf_clearance=x', userAgent: 'UA', expiresAt: '2030-01-01T00:00:00Z' })
      },
      refused: () => {}
    }
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      cloudflare,
      routes: [
        { match: /alpha1\.test/, handle: (r) => (r.headers?.cookie?.includes('cf_clearance') ? ok(hit('Dune', HASH_A, 5)) : challenge()(r)) },
        { match: /alpha2\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) }
      ]
    })
    await some.service.search(q) // alpha1: check passed through the window
    expect(windows).toBe(1)
    await some.service.search(q) // trial of alpha2: clean
    await some.service.search(q)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha1', 'alpha2', 'alpha2'])
    expect(windows).toBe(1)
  })

  it('looking at another address that turns out to be behind a check never opens its window or loses the answer', async () => {
    let windows = 0
    const cloudflare: CloudflareSolver = {
      clearance: () => {
        windows++
        return Promise.reject(new CheckNeededError('Alpha', 'shown'))
      },
      refused: () => {}
    }
    const some = setup({
      recommended: ['alpha'],
      definitions: { alpha: defA },
      cloudflare,
      routes: [
        { match: /alpha1\.test/, handle: () => ok(hit('Dune', HASH_A, 5)) },
        { match: /alpha2\.test/, handle: challenge() }
      ]
    })
    await some.service.search(q)
    expect(await some.service.search(q)).toHaveLength(1)
    await some.service.search(q)
    expect(hosts(some.urls)).toEqual(['alpha1', 'alpha2', 'alpha1', 'alpha1'])
    expect(windows).toBe(0)
  })

  it('keeps what it learned about addresses across restarts', async () => {
    const box = { advance: (_ms: number) => {} }
    const some = setup({ recommended: ['alpha'], definitions: { alpha: defA }, routes: [{ match: /alpha\d\.test/, handle: after(box, 120) }] })
    box.advance = some.advance
    await some.service.search(q)
    const row = some.db.prepare("SELECT working_url, address_stats FROM indexer_health WHERE definition_id = 'alpha'").get() as { working_url: string; address_stats: string }
    expect(row.working_url).toBe('https://alpha1.test/')
    expect(JSON.parse(row.address_stats)['https://alpha1.test/']).toMatchObject({ ms: 120, challenged: false, failures: 0 })
  })
})

describe('sites for one kind of thing', () => {
  // Nyaa, listed for anime in the shipped recommended file; the test gives it the definition of defA, carrying films and music.
  const nyaa = { nyaasi: defA.replace('name: Alpha', 'name: Nyaa').replace('- {id: 1, cat: Movies/HD}', '- {id: 1, cat: Movies/HD}\n    - {id: 2, cat: Audio}') }
  const answers: Route = { match: /alpha\d\.test\/api\/search/, handle: () => ok(hit('Dragon Ball Z Bojack Unbound 1993', HASH_A, 50)) }

  async function withNyaa() {
    const found = setup({ useRecommended: false, definitions: nyaa, routes: [answers] })
    await found.service.saveAccount({ definitionId: 'nyaasi', credentials: {}, enabled: true })
    return found
  }
  const askedFor = async (service: IndexersService, query: Parameters<IndexersService['search']>[0]): Promise<string[]> => {
    let asked: string[] = []
    await service.search(query, { onSites: (names) => (asked = names) })
    return asked
  }

  it('asks Nyaa for an anime film', async () => {
    const { service } = await withNyaa()
    expect(await askedFor(service, { media: 'movie', text: 'Dragon Ball Z Bojack Unbound 1993', content: ['anime'] })).toEqual(['Nyaa'])
  })

  it('leaves Nyaa out of a search that is not for anime, music included', async () => {
    const { service, requests } = await withNyaa()
    expect(await askedFor(service, { media: 'movie', text: 'Seven Samurai 1954' })).toEqual([])
    expect(await askedFor(service, { media: 'music', text: 'Joe Hisaishi', content: ['anime'] })).toEqual([])
    expect(requests).toEqual([])
  })

  it('needs no account while the recommended sites are on: asked for anime, and for nothing else', async () => {
    const { service } = setup({ definitions: nyaa, routes: [answers] })
    expect(await askedFor(service, { media: 'movie', text: 'Dragon Ball Z Bojack Unbound 1993', content: ['anime'] })).toContain('Nyaa')
    expect(await askedFor(service, { media: 'movie', text: 'Seven Samurai 1954' })).not.toContain('Nyaa')
    expect(await askedFor(service, { media: 'music', text: 'Joe Hisaishi', content: ['anime'] })).not.toContain('Nyaa')
  })

  it('is never asked once the person keeps their own list without it', async () => {
    const { service } = setup({ useRecommended: false, definitions: nyaa, routes: [answers] })
    expect(await askedFor(service, { media: 'movie', text: 'Dragon Ball Z Bojack Unbound 1993', content: ['anime'] })).toEqual([])
  })
})
