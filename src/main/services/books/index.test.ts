import { describe, expect, it } from 'vitest'
import { createPoliteClient, type HttpRequest } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import type { ZlibraryCopy } from '../zlibrary/types'
import { createBooksService } from './index'
import { volumeLabel } from './labels'
import { createTestDb } from '@test/helpers/db'
import { fixture } from '@test/helpers/http'

// Recorded answers of Open Library and AniList, cut down to a few entries and the fields the catalog reads.
type Answer = string | object | 'down'
interface Site {
  /** Answers by a piece of the decoded address, or of the AniList variables; the first that fits. */
  [piece: string]: Answer
}

const DOWN = 'down'
const NOTHING = { docs: [], data: { Page: { media: [] } }, entries: [] }

const copy = (volume: number, over: Partial<ZlibraryCopy> = {}): ZlibraryCopy => ({
  id: String(volume),
  hash: 'h',
  dl: null,
  title: `One Piece, Vol. ${volume}`,
  author: 'Eiichiro Oda',
  series: null,
  volume,
  year: null,
  publisher: null,
  edition: null,
  identifiers: [],
  language: 'en',
  extension: 'cbz',
  sizeBytes: null,
  md5: null,
  ...over
})

function books(site: Site, copies: ZlibraryCopy[] | 'down' = []) {
  const db = createTestDb()
  const requests: string[] = []
  const transport = async (request: HttpRequest) => {
    const asked = `${decodeURIComponent(request.url).replaceAll('+', ' ')} ${String(request.body ?? '')}`
    // Covers are fetched on their own, after the answer.
    if (/^https:\/\/(?:covers\.openlibrary\.org|s4\.anilist\.co)\//.test(request.url)) return { status: 404, headers: {}, body: new Uint8Array() }
    requests.push(asked)
    const found = Object.entries(site).find(([piece]) => asked.includes(piece))?.[1] ?? NOTHING
    if (found === DOWN) return { status: 404, headers: {}, body: new Uint8Array() }
    const body = typeof found === 'string' ? fixture('books', found) : JSON.stringify(found)
    return { status: 200, headers: {}, body: new TextEncoder().encode(body) }
  }
  const http = createPoliteClient({ transport, sleep: async () => {} })
  const deps = { db, http, paths: { userData: '/nowhere' }, settings: { get: () => ({ language: 'en' }) } } as unknown as ServiceDeps
  const zlibrary = {
    search: async () => {
      if (copies === DOWN) throw new Error('no address answered')
      return copies
    }
  }
  const service = createBooksService(deps, { zlibrary })
  const downloaded = (bookId: string, volume: number | null) =>
    db
      .prepare("INSERT INTO history (item_kind, book_id, volume, title, method, dest_path, downloaded_at) VALUES ('book', ?, ?, 't', 'zlibrary', '/b', '2026-01-01')")
      .run(bookId, volume)
  return { service, downloaded, requests }
}

const PRIDE: Site = { 'q=Pride and Prejudice': 'pride-search.json', '"q":"Pride and Prejudice"': 'pride-anilist.json' }
const SAGA: Site = { 'q=Saga&': 'saga-search.json', 'key:/works/OL16799356W': 'saga-work.json', 'q=title:("Saga")': 'saga-series.json' }
const ONE_PIECE: Site = {
  'q=One Piece&': 'onepiece-search.json',
  '"q":"One Piece"': 'onepiece-anilist.json',
  '"id":30013': 'onepiece-manga.json',
  'q=title:(': 'onepiece-series.json'
}

const work = (n: number, title: string, over: object = {}) => ({
  key: `/works/OL${n}W`,
  title,
  author_name: ['J.R.R. Tolkien'],
  first_publish_year: 1954,
  readinglog_count: 1000,
  ...over
})
const inRings = (position?: number) => ({ series_name: ['The Lord of the Rings'], ...(position === undefined ? {} : { series_position: [String(position)] }) })
const RINGS = {
  docs: [
    work(3, 'The Return of the King', { ...inRings(3), readinglog_count: 3000 }),
    work(9, 'The Lord of the Rings Sketchbook', { author_name: ['Alan Lee'], readinglog_count: 50 }),
    work(1, 'The Fellowship of the Ring', inRings(1)),
    work(4, 'The Lord of the Rings', { ...inRings(), readinglog_count: 2000 }),
    work(2, 'The Two Towers', { ...inRings(2), readinglog_count: 2000 }),
    // The second volume again, as another entry of the catalog.
    work(8, 'The Two Towers', { ...inRings(2), readinglog_count: 5 })
  ]
}

describe('search', () => {
  it('shows a series that is typed whole, then each volume once in reading order, then books about it', async () => {
    const { service } = books({ 'q=lord of the rings': RINGS })
    const { hits } = await service.search('lord of the rings')
    expect(hits.map((hit) => hit.title)).toEqual([
      'The Lord of the Rings',
      'The Fellowship of the Ring',
      'The Two Towers',
      'The Return of the King',
      'The Lord of the Rings Sketchbook'
    ])
  })

  it('finds the book when "audiobook" is typed with its title', async () => {
    const { service, requests } = books({ 'q=lord of the rings': RINGS })
    const { hits } = await service.search('lord of the rings audiobook')
    expect(hits[0]?.title).toBe('The Lord of the Rings')
    expect(requests.filter((request) => /audiobook/i.test(request))).toEqual([])
  })

  it('finds a book by an Amazon number only Z-Library knows, through the ISBN of the same copy', async () => {
    const { service } = books({ 'q=9780618002245': { docs: [work(4, 'The Lord of the Rings')] } }, [
      copy(1, { title: 'Another', identifiers: ['B000000000'] }),
      copy(2, { title: 'LOTR', identifiers: ['B002RIA062', '9780618002245'] })
    ])
    expect((await service.search('b002ria062')).hits.map((hit) => hit.id)).toEqual(['ol:OL4W'])
  })

  it('says the search is incomplete when nobody could say which book an Amazon number is', async () => {
    expect(await books({}, DOWN).service.search('B002RIA062')).toEqual({ hits: [], complete: false })
  })

  it('puts the novel first, once, and leaves its study guides and its manga apart from it', async () => {
    const { service } = books(PRIDE)
    const { hits, complete } = await service.search('Pride and Prejudice')
    expect(complete).toBe(true)
    expect(hits[0]).toMatchObject({ id: 'ol:OL66554W', kind: 'book', title: 'Pride and Prejudice', authors: ['Jane Austen'], year: 1813, mark: 'none' })
    expect(hits[0]!.coverUrl).toMatch(/^babi-img:\/\/books\/ol\/m\/\d+$/)
    expect(hits.filter((hit) => hit.authors[0] === 'Jane Austen')).toHaveLength(1)
    expect(hits.map((hit) => hit.id)).toContain('al:70237')
    expect(hits.filter((hit) => /notes/i.test(hit.title))).toEqual([])
  })

  it('shows a study guide to someone who asks for one', async () => {
    const { service } = books({ 'q=': 'pride-search.json' })
    expect((await service.search('CliffsNotes Pride and Prejudice')).hits[0]!.title).toMatch(/^CliffsNotes/)
  })

  it('makes one comic of its volumes, and says when only some are downloaded', async () => {
    const { service, downloaded } = books(SAGA)
    downloaded('ol:OL16799356W', 2)
    const { hits } = await service.search('Saga')
    expect(hits[0]).toMatchObject({ id: 'ol:OL16799356W', kind: 'comic', title: 'Saga', authors: ['Brian K. Vaughan'], mark: 'partly' })
    expect(hits.filter((hit) => hit.title.startsWith('Saga'))).toHaveLength(1)
  })

  it('shows a manga both catalogs know once, under its AniList entry', async () => {
    const { service } = books(ONE_PIECE)
    const { hits } = await service.search('One Piece')
    expect(hits[0]).toMatchObject({ id: 'al:30013', kind: 'manga', title: 'One Piece' })
    expect(hits.filter((hit) => hit.id.startsWith('ol:'))).toEqual([])
  })

  it('answers from the other catalog when one is down, and fails only when both are', async () => {
    const withoutAniList = books({ ...ONE_PIECE, '"q":"One Piece"': DOWN })
    expect(await withoutAniList.service.search('One Piece')).toMatchObject({ complete: false, hits: [{ title: 'ONE PIECE', kind: 'manga' }] })
    const withoutOpenLibrary = books({ ...ONE_PIECE, 'q=One Piece&': DOWN })
    const answer = await withoutOpenLibrary.service.search('One Piece')
    expect(answer.complete).toBe(false)
    expect(answer.hits[0]!.id).toBe('al:30013')
    await expect(books({ '': DOWN }).service.search('One Piece')).rejects.toMatchObject({ name: 'AppError' })
  })

  it('asks once for the same words, but marks what was downloaded since', async () => {
    const { service, downloaded, requests } = books(PRIDE)
    await service.search('Pride and Prejudice')
    const asked = requests.length
    downloaded('ol:OL66554W', null)
    expect((await service.search('pride and prejudice')).hits[0]!.mark).toBe('downloaded')
    expect(requests).toHaveLength(asked)
  })
})

describe('editions', () => {
  it('lists the editions of every entry merged into a result, a printing entered twice only once', async () => {
    const { service } = books({
      'q=the two towers': { docs: [work(2, 'The Two Towers'), work(8, 'The Two Towers', { readinglog_count: 5 })] },
      '/works/OL2W/editions': {
        size: 2,
        entries: [
          { title: 'The Two Towers', publishers: ['Mariner'], publish_date: 'June 1, 1999', isbn_10: ['0618002235'], languages: [{ key: '/languages/eng' }] },
          { title: 'Les deux tours', publish_date: '1972', languages: [{ key: '/languages/fre' }] }
        ]
      },
      '/works/OL8W/editions': { size: 1, entries: [{ title: 'Two Towers', isbn_13: ['978-0-618-00223-8'], physical_format: 'Paperback' }] }
    })
    const { hits } = await service.search('the two towers')
    expect(hits).toHaveLength(1)
    const { editions, more } = await service.editions(hits[0]!.id)
    expect(more).toBe(0)
    expect(editions).toMatchObject([
      { title: 'The Two Towers', publisher: 'Mariner', year: 1999, language: 'en', format: 'Paperback' },
      { title: 'Les deux tours', year: 1972, language: 'fr' }
    ])
  })
})

describe('details', () => {
  it('lists the volumes of a comic, without its collected editions', async () => {
    const { service, downloaded } = books(SAGA)
    downloaded('ol:OL16799356W', 2)
    const saga = await service.details('ol:OL16799356W')
    expect(saga.volumes!.map((v) => [v.number, v.mark])).toEqual([1, 2, 3, 4, 5, 6, 7, 8].map((n) => [n, n === 2 ? 'downloaded' : 'none']))
    expect(saga.volumes!.every((v) => v.coverUrl !== null)).toBe(true)
    expect(saga.mark).toBe('partly')
  })

  it('counts the volumes of a running manga from both libraries, leaving no hole and trusting no stray copy', async () => {
    const { service } = books(ONE_PIECE, [copy(11), copy(14, { title: 'Bleach, Vol. 14', author: 'Tite Kubo' }), copy(900)])
    const manga = await service.details('al:30013')
    expect(manga.volumes!.map((v) => v.number)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])
    expect(manga.otherTitles).toContain('ワンピース')
    expect(manga.description).toMatch(/Luffy/)
  })

  it('fails rather than showing a running manga without volumes when neither library answers', async () => {
    const { service } = books({ ...ONE_PIECE, 'q=title:(': DOWN }, DOWN)
    await expect(service.details('al:30013')).rejects.toMatchObject({ name: 'AppError' })
  })
})

describe('the title of a volume', () => {
  it.each([
    ['Blacksad', 'Arctic Nation/Blacksad vol. 2', 'Arctic Nation'],
    ['Iznogoud, tome 2', "Les complots d'Iznogoud", "Les complots d'Iznogoud"],
    ['Iznogoud, tome 5', 'Des astres pour Iznogoud', 'Des astres pour Iznogoud'],
    ['Saga, Volume Five', null, '']
  ])('%s, %s', (title, subtitle, own) => {
    expect(volumeLabel(title, subtitle, true)?.title).toBe(own)
  })
})
