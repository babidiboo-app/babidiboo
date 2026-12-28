import { describe, expect, it } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import { replay, type ReplayStep } from '@test/helpers/http'
import { createPoliteClient } from '../../http/polite'
import { BUILDS_GITHUB_URL } from '@shared/builds'
import { createBuildsSource } from '../builds/source'
import type { Tor } from '../builds/tor'
import { bundledCatalog, bundledDefinition, bundledRecommended } from './bundled'
import { parseDefinition } from './cardigann/definition'
import { credentialFields } from './catalog'
import { createFeeds, PROWLARR_FEED, RECOMMENDED_FILE } from './feeds'

const RECOMMENDED_URL = `${BUILDS_GITHUB_URL}/${RECOMMENDED_FILE}`

const indexEntry = (over: Record<string, unknown> = {}) => ({
  id: 'newsite',
  file: 'newsite.yml',
  name: 'New Site',
  description: 'A tracker',
  type: 'private',
  language: 'fr-FR',
  protocol: 'torrent',
  implementation: 'cardigann',
  sha: 'sha-1',
  caps: { categorymappings: [{ cat: 'Movies' }, { cat: 'TV/HD' }] },
  settings: [
    { name: 'username', type: 'text', label: 'Username' },
    { name: 'password', type: 'password', label: 'Password' },
    { name: 'freeleech', type: 'checkbox', label: 'Freeleech only' }
  ],
  ...over
})

const definitionYaml = (name: string) => `id: newsite
name: ${name}
type: private
links: ["https://new.test/"]
search:
  paths: [{path: s}]
  rows: {selector: tr}
  fields: {title: {selector: a}}
`

function setup(steps: ReplayStep[]) {
  const db = createTestDb()
  const r = replay(steps)
  const http = createPoliteClient({ transport: r.transport, sleep: async () => {} })
  return { feeds: createFeeds({ db, http, builds: createBuildsSource({ http, tor: null, webRefused: null, log: () => {} }) }), r }
}

describe('feeds', () => {
  it('answers from the bundled copies before anything was fetched', () => {
    const { feeds, r } = setup([])
    expect(feeds.recommended()).toEqual(bundledRecommended)
    expect(feeds.catalog()).toEqual(bundledCatalog)
    expect(feeds.definition('yts')?.name).toBe('YTS')
    expect(feeds.definition('nope')).toBeNull()
    expect(r.requests).toEqual([])
  })

  it('paces 1337x at one second whichever copy of its definition is used, and leaves other sites at theirs', async () => {
    const { feeds } = setup([])
    expect(feeds.definition('1337x')?.requestDelay).toBe(1)
    expect(feeds.definition('yts')?.requestDelay).toBe(parseDefinition(bundledDefinition('yts')!).requestDelay)
    // a copy fetched from the live feed carries Prowlarr's 3 s; it is paced the same
    const db = createTestDb()
    const stored = bundledDefinition('1337x')!
    expect(stored).toMatch(/requestDelay: 3/)
    const http = createPoliteClient({ transport: replay([]).transport, sleep: async () => {} })
    const fetched = createFeeds({ db, http, builds: createBuildsSource({ http, tor: null, webRefused: null, log: () => {} }) })
    expect(fetched.definition('1337x')?.requestDelay).toBe(1)
  })

  it('stores what it fetches and prefers it afterwards', async () => {
    const recommended = { sites: [{ id: 'x', name: 'X', music: true, video: false }], languages: [] }
    const { feeds, r } = setup([
      { url: PROWLARR_FEED, body: [indexEntry(), indexEntry({ id: 'usenet', protocol: 'usenet' })], headers: { etag: 'W/"1"' } },
      { url: RECOMMENDED_URL, body: recommended },
      { url: `${PROWLARR_FEED}/newsite.yml`, body: definitionYaml('New Site v2') }
    ])
    const report = await feeds.refresh(['newsite'])
    r.assertDone()
    expect(report.failed).toEqual([])
    expect(feeds.recommended()).toEqual({ ...recommended, contents: bundledRecommended.contents, backups: bundledRecommended.backups })
    expect(feeds.catalog().filter((e) => !['knaben', 'ext'].includes(e.id))).toEqual([
      {
        id: 'newsite',
        name: 'New Site',
        description: 'A tracker',
        language: 'fr-FR',
        privacy: 'private',
        media: ['movie', 'tv'],
        fields: [
          { name: 'username', label: 'Login', kind: 'text' },
          { name: 'password', label: 'Password', kind: 'password' }
        ]
      }
    ])
    expect(feeds.definition('newsite')?.name).toBe('New Site v2')
  })

  it('asks again with the stored etag and keeps the copy on 304', async () => {
    const { feeds, r } = setup([
      { url: PROWLARR_FEED, body: [indexEntry()], headers: { etag: 'W/"1"' } },
      { url: RECOMMENDED_URL, body: bundledRecommended },
      { url: `${PROWLARR_FEED}/newsite.yml`, body: definitionYaml('New Site') },
      { url: PROWLARR_FEED, status: 304 },
      { url: RECOMMENDED_URL, status: 304 }
    ])
    await feeds.refresh(['newsite'])
    const report = await feeds.refresh(['newsite'])
    r.assertDone()
    expect(r.requests[3]!.headers).toMatchObject({ 'if-none-match': 'W/"1"' })
    expect(report).toEqual({ updated: [], failed: [] })
    // same checksum in the index: the definition is not downloaded again (no 6th request was scripted)
    expect(feeds.catalog().map((e) => e.id)).toEqual(['ext', 'knaben', 'newsite'])
  })

  it('downloads a definition again when the index shows a new checksum', async () => {
    const { feeds, r } = setup([
      { url: PROWLARR_FEED, body: [indexEntry()] },
      { url: RECOMMENDED_URL, body: bundledRecommended },
      { url: `${PROWLARR_FEED}/newsite.yml`, body: definitionYaml('Old') },
      { url: PROWLARR_FEED, body: [indexEntry({ sha: 'sha-2' })] },
      { url: RECOMMENDED_URL, status: 304 },
      { url: `${PROWLARR_FEED}/newsite.yml`, body: definitionYaml('Newer') }
    ])
    await feeds.refresh(['newsite'])
    await feeds.refresh(['newsite'])
    r.assertDone()
    expect(feeds.definition('newsite')?.name).toBe('Newer')
  })

  it('never throws: failures are reported and the bundled copies stay in use', async () => {
    const { feeds } = setup([
      { url: PROWLARR_FEED, fail: new Error('offline') },
      { url: RECOMMENDED_URL, status: 500, body: 'oops' }
    ])
    const report = await feeds.refresh(['yts'])
    expect(report.updated).toEqual([])
    expect(report.failed.sort()).toEqual(['prowlarr:index', 'recommended'])
    expect(feeds.recommended()).toEqual(bundledRecommended)
    expect(feeds.definition('yts')?.id).toBe('yts')
  })

  it('rejects a feed of the wrong shape rather than storing it', async () => {
    const { feeds } = setup([
      { url: PROWLARR_FEED, body: { not: 'a list' } },
      { url: RECOMMENDED_URL, body: { sites: 'nope' } }
    ])
    const report = await feeds.refresh([])
    expect(report.failed).toHaveLength(2)
    expect(feeds.catalog()).toEqual(bundledCatalog)
  })

  it('takes a recommended-sites file with sites per kind of thing, leaving out kinds this version does not know', async () => {
    const anime = { kind: 'anime', sites: [{ id: 'nyaasi', name: 'Nyaa' }] }
    const { feeds } = setup([
      { url: PROWLARR_FEED, body: [] },
      { url: RECOMMENDED_URL, body: { sites: [], languages: [], contents: [anime, { kind: 'concerts', sites: [{ id: 'etree', name: 'BT.etree' }] }] } }
    ])
    expect((await feeds.refresh([])).failed).toEqual([])
    expect(feeds.recommended().contents).toEqual([anime])
  })

  it('refuses a recommended-sites file whose sites per kind are malformed', async () => {
    const { feeds } = setup([
      { url: PROWLARR_FEED, body: [] },
      { url: RECOMMENDED_URL, body: { sites: [], languages: [], contents: [{ kind: 'anime', sites: [{ id: 'nyaasi' }] }] } }
    ])
    expect((await feeds.refresh([])).failed).toEqual(['recommended'])
    expect(feeds.recommended()).toEqual(bundledRecommended)
  })

  it('keeps its own sites per kind of thing while the stored file predates them (first start after an update)', async () => {
    const { feeds } = setup([
      { url: PROWLARR_FEED, body: [] },
      { url: RECOMMENDED_URL, body: { sites: [{ id: 'x', name: 'X', music: true, video: true }], languages: [] } }
    ])
    expect((await feeds.refresh([])).failed).toEqual([])
    expect(feeds.recommended().sites.map((s) => s.id)).toEqual(['x'])
    expect(feeds.recommended().contents).toEqual(bundledRecommended.contents)
  })

  it('reads the recommended-sites file through Tor first, and from the onion address when the web copy is unusable', async () => {
    const onion = 'http://example.onion'
    const recommended = { sites: [{ id: 'x', name: 'X', music: true, video: false }], languages: [] }
    const db = createTestDb()
    const web = replay([{ url: PROWLARR_FEED, body: [] }])
    const overTor = replay([
      { url: RECOMMENDED_URL, body: { sites: 'nope' } },
      { url: `${onion}/${RECOMMENDED_FILE}`, body: recommended }
    ])
    const tor: Tor = { acquire: async () => ({ socks: '127.0.0.1:9150', release: () => {} }) }
    const http = createPoliteClient({ transport: web.transport, sleep: async () => {} })
    const torHttp = (socks: string) => {
      expect(socks).toBe('127.0.0.1:9150')
      return createPoliteClient({ transport: overTor.transport, sleep: async () => {} })
    }
    const log: string[] = []
    const builds = createBuildsSource({ http, tor, webRefused: null, onionUrls: [onion], webUrls: [BUILDS_GITHUB_URL], torHttp, log: (line) => log.push(line) })
    const report = await createFeeds({ db, http, builds }).refresh([])
    web.assertDone()
    overTor.assertDone()
    expect(report.failed).toEqual([])
    expect(createFeeds({ db, http, builds }).recommended()).toEqual({ ...recommended, contents: bundledRecommended.contents, backups: bundledRecommended.backups })
    expect(log).toEqual([
      `recommended sites: failed over Tor at ${BUILDS_GITHUB_URL} (The recommended-sites file has an unexpected shape); trying the next address`,
      `recommended sites: done over Tor at ${onion}`
    ])
  })

  it('keeps the old definition when the new one is unreadable', async () => {
    const { feeds } = setup([
      { url: PROWLARR_FEED, body: [indexEntry()] },
      { url: RECOMMENDED_URL, body: bundledRecommended },
      { url: `${PROWLARR_FEED}/newsite.yml`, body: definitionYaml('Good') },
      { url: PROWLARR_FEED, body: [indexEntry({ sha: 'sha-2' })] },
      { url: RECOMMENDED_URL, status: 304 },
      { url: `${PROWLARR_FEED}/newsite.yml`, body: 'just: [a, broken' }
    ])
    await feeds.refresh(['newsite'])
    const report = await feeds.refresh(['newsite'])
    expect(report.failed).toEqual(['prowlarr:def:newsite'])
    expect(feeds.definition('newsite')?.name).toBe('Good')
  })
})

describe('credentialFields', () => {
  it('keeps only text and password settings and gives them plain labels', () => {
    expect(
      credentialFields([
        { name: 'apikey', type: 'text', label: 'Api-Key' },
        { name: 'username', type: 'text' },
        { name: 'sort', type: 'select' },
        { name: 'weird', type: 'password', label: 'Weird Thing' }
      ])
    ).toEqual([
      { name: 'apikey', label: 'API key', kind: 'text' },
      { name: 'username', label: 'Login', kind: 'text' },
      { name: 'weird', label: 'Weird Thing', kind: 'password' }
    ])
    expect(credentialFields(undefined)).toEqual([])
  })
})
