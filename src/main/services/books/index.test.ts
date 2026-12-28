import { describe, expect, it } from 'vitest'
import { createPoliteClient, type HttpRequest } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import type { BookCovers } from './covers'
import type { ZlibraryCopy } from '../zlibrary/types'
import { fillVolumes, groupWorks } from './groups'
import { createBooksService } from './index'
import { volumeLabel } from './labels'
import type { Work } from './openLibrary'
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
  pages: null,
  coverUrl: null,
  language: 'en',
  extension: 'cbz',
  sizeBytes: null,
  md5: null,
  ...over
})

const NO_COVERS: BookCovers = { chosen: {}, common: {}, editions: {} }

function books(site: Site, copies: ZlibraryCopy[] | 'down' = [], { covers = NO_COVERS, language = 'en', shows = [] as { name: string; original: string }[] } = {}) {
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
  const deps = { db, http, paths: { userData: '/nowhere' }, settings: { get: () => ({ language }) } } as unknown as ServiceDeps
  const zlibrary = {
    search: async () => {
      if (copies === DOWN) throw new Error('no address answered')
      return copies
    }
  }
  const service = createBooksService(deps, { zlibrary, tmdb: { asianSeries: async (query) => shows.filter((show) => show.name === query || show.original === query) }, covers })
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

  it('says which volumes of its series a book holds, and only of the whole story that it is whole', async () => {
    const rings = (n: number, title: string, position: string) => work(n, title, { ...inRings(), series_position: [position] })
    const { service } = books({ 'q=lord of the rings': { docs: [rings(4, 'The Lord of the Rings', '1-3'), rings(1, 'The Fellowship of the Ring', '1'), work(9, 'The Lord of the Rings Sketchbook', { author_name: ['Alan Lee'], readinglog_count: 50 })] } })
    const places = new Map((await service.search('lord of the rings')).hits.map((hit) => [hit.title, hit.place]))
    expect(places.get('The Lord of the Rings')).toEqual({ name: 'The Lord of the Rings', from: 1, to: 3, whole: true })
    expect(places.get('The Fellowship of the Ring')).toEqual({ name: 'The Lord of the Rings', from: 1, to: 1, whole: false })
    expect(places.get('The Lord of the Rings Sketchbook')).toBeNull()
  })

  it.each([
    ['the picked cover in the app’s language', { chosen: { fr: { 4: 11 }, en: { 4: 12 } }, common: { fr: { 4: 13 } } }, 11],
    ['the most read edition when every cover looked at was spoiled', { chosen: { fr: { 4: 0 }, en: { 4: 12 } }, common: { fr: { 4: 13 } } }, 13],
    ['the English pick when the app’s language has none', { chosen: { en: { 4: 12 } }, common: {} }, 12],
    ['the catalog’s own cover for a book not on the list', { chosen: {}, common: {} }, 14]
  ])('shows %s', async (_what, known, cover) => {
    const site = { 'q=lord of the rings': { docs: [work(4, 'The Lord of the Rings', { cover_i: 14 })] } }
    const { service } = books(site, [], { covers: { ...known, editions: {} }, language: 'fr' })
    expect((await service.search('lord of the rings')).hits[0]!.coverUrl).toBe(`babi-img://books/ol/m/${cover}`)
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

  it('shows each story of one hero under its own name', async () => {
    const batman = (n: number, subtitle: string, author: string, subject: string[]) => work(n, 'Batman', { subtitle, author_name: [author], subject })
    // Only the library shelf numbers say that the first one is a comic.
    const miller = batman(1, 'year one', 'Frank Miller', ['Batman (Fictitious character)', 'Pn6728.b36 m547 2005', '741.5/973'])
    const site = { 'q=batman': { docs: [miller, batman(2, 'the killing joke', 'Alan Moore', ['Comic books, strips, etc.'])] } }
    const { hits } = await books(site).service.search('batman')
    expect(hits.map((hit) => hit.title).sort()).toEqual(['Batman: the killing joke', 'Batman: year one'])
  })

  const media = (id: number, english: string, native: string, more: object = {}) => ({
    id, format: 'MANGA', volumes: 3, title: { english, romaji: english, native }, staff: { edges: [{ role: 'Story & Art', node: { name: { full: 'Naoki Urasawa', native: '浦沢直樹' } } }] }, ...more
  })
  const anilist = (...found: object[]) => ({ data: { Page: { media: found } } })

  it('finds a manga by its French name, which only TMDB knows', async () => {
    const shows = [{ name: "Les Carnets de l'apothicaire", original: '薬屋のひとりごと' }]
    const site = { '"q":"薬屋のひとりごと"': anilist(media(7, 'The Apothecary Diaries', '薬屋のひとりごと')) }
    const { hits } = await books(site, [], { language: 'fr', shows }).service.search("Les Carnets de l'apothicaire")
    expect(hits[0]?.id).toBe('al:7')
  })

  it('finds a manga typed with its author, whom AniList does not search', async () => {
    const site = {
      'q=monster urasawa': {
        docs: [work(1, 'Monster, Vol. 1', { author_name: ['Naoki Urasawa'], subject: ['Manga'] }), work(2, '12. monster', { author_name: ['urasaWa'], readinglog_count: 1 })]
      },
      '"q":"Monster"': anilist(media(8, 'Monster', 'モンスター', { popularity: 100_000 }))
    }
    expect((await books(site).service.search('monster urasawa')).hits[0]?.id).toBe('al:8')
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

  it('puts the editions most readers have first, then those with a cover', async () => {
    const entry = (id: number, over: object = {}) => ({ key: `/books/OL${id}M`, title: `Edition ${id}`, publish_date: String(2000 + id), ...over })
    const site = {
      'key:/works/OL2W': { docs: [work(2, 'The Two Towers')] },
      '/works/OL2W/editions': { size: 4, entries: [entry(4), entry(3, { covers: [-1, 33], number_of_pages: 400 }), entry(2), entry(1)] }
    }
    const { service } = books(site, [], { covers: { ...NO_COVERS, editions: { 2: [1, 2] } } })
    const { editions } = await service.editions('ol:OL2W')
    expect(editions.map((edition) => edition.title)).toEqual(['Edition 1', 'Edition 2', 'Edition 3', 'Edition 4'])
    expect(editions[2]).toMatchObject({ coverUrl: 'babi-img://books/ol/m/33', pages: 400 })
  })

  it('leaves out an edition without a cover that reads like another, never one with its own', async () => {
    const entry = (id: number, publisher: string, over: object = {}) => ({ key: `/books/OL${id}M`, title: 'The Two Towers', publishers: [publisher], publish_date: '2009', isbn_13: [`978000000${id}000`], ...over })
    const site = {
      'key:/works/OL2W': { docs: [work(2, 'The Two Towers')] },
      '/works/OL2W/editions': {
        size: 5,
        entries: [entry(1, 'HarperCollins', { covers: [31] }), entry(2, 'HarperCollins UK', { covers: [32] }), entry(3, 'HarperCollins Publishers'), entry(4, 'HarperCollins', { number_of_pages: 400 }), entry(5, 'HarperCollins', { publish_date: '2010' })]
      }
    }
    const { editions } = await books(site).service.editions('ol:OL2W')
    expect(editions.map(({ coverUrl, year, pages }) => [coverUrl?.split('/').pop() ?? null, year, pages])).toEqual([
      ['31', 2009, null],
      ['32', 2009, null],
      [null, 2010, null],
      [null, 2009, 400]
    ])
  })
})

describe('details', () => {
  it('shows the cover the search result showed, though the catalog names another one for the book itself', async () => {
    const site = {
      'q=lord of the rings': { docs: [work(4, 'The Lord of the Rings', { cover_i: 14 })] },
      'key:/works/OL4W': { docs: [work(4, 'The Lord of the Rings', { cover_i: 15 })] }
    }
    const { service } = books(site)
    expect((await service.details('ol:OL4W')).coverUrl).toContain('/15')
    await service.search('lord of the rings')
    expect((await service.details('ol:OL4W')).coverUrl).toContain('/14')
  })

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

  it('looks for copies of a manga under its French name first, and not under the name of its sequel', async () => {
    const raw = {
      id: 42, format: 'MANGA', volumes: 2, title: { english: 'Dragon Ball', romaji: 'DRAGON BALL', native: 'ドラゴンボール' }, synonyms: ['Dragonball Z', 'Perles du dragon'],
      staff: { edges: [{ role: 'Story & Art', node: { name: { full: 'Akira Toriyama' } } }] }
    }
    const { service } = books({ '"id":42': { data: { Media: raw } } }, [], { language: 'fr', shows: [{ name: 'Les Sept Boules', original: 'ドラゴンボール' }] })
    const { otherTitles } = await service.details('al:42')
    expect(otherTitles[0]).toBe('Les Sept Boules')
    expect(otherTitles).toContain('Perles du dragon')
    expect(otherTitles).not.toContain('Dragonball Z')
  })

  it('tells who only wrote the novel a manga is drawn from', async () => {
    const edge = (role: string, full: string) => ({ role, node: { name: { full } } })
    const raw = (edges: unknown[]) => ({ id: 42, format: 'MANGA', volumes: 2, title: { english: 'Overlord' }, staff: { edges } })
    const novelists = async (edges: unknown[]) => (await books({ '"id":42': { data: { Media: raw(edges) } } }).service.details('al:42')).novelists
    expect(await novelists([edge('Original Story', 'Kugane Maruyama'), edge('Art', 'Fugin Miyama')])).toEqual(['Kugane Maruyama'])
    expect(await novelists([edge('Original Creator', 'ONE'), edge('Story & Art', 'ONE')])).toBeUndefined()
    expect(await novelists([edge('Original Creator', 'ONE')])).toBeUndefined()
  })

  it('fails rather than showing a running manga without volumes when neither library answers', async () => {
    const { service } = books({ ...ONE_PIECE, 'q=title:(': DOWN }, DOWN)
    await expect(service.details('al:30013')).rejects.toMatchObject({ name: 'AppError' })
  })
})

describe('the names of a book by language', () => {
  it('go by the language its editions state, and by no guess when they state none', async () => {
    const edition = (title: string, language?: string) => ({ title, ...(language ? { languages: [{ key: `/languages/${language}` }] } : {}) })
    const { service } = books({
      'key:/works/OL1W': { docs: [work(1, 'Män som hatar kvinnor')] },
      '/works/OL1W/editions.json': {
        entries: [
          edition('Millénium', 'fre'),
          edition("Les hommes qui n'aimaient pas les femmes", 'fre'),
          edition("Les hommes qui n'aimaient pas les femmes", 'fre'),
          edition('The Girl with the Dragon Tattoo', 'eng'),
          edition('Los hombres que no amaban a las mujeres', 'spa'),
          edition('Verblendung')
        ]
      }
    })
    const { titlesIn, otherTitles } = await service.details('ol:OL1W')
    expect(titlesIn).toEqual({
      en: ['The Girl with the Dragon Tattoo'],
      fr: ["Les hommes qui n'aimaient pas les femmes", 'Millénium'],
      es: ['Los hombres que no amaban a las mujeres']
    })
    expect(otherTitles).not.toContain('Los hombres que no amaban a las mujeres')
  })
})

describe('the title of a volume', () => {
  it.each([
    ['Blacksad', 'Arctic Nation/Blacksad vol. 2', 'Arctic Nation'],
    ['Iznogoud, tome 2', "Les complots d'Iznogoud", "Les complots d'Iznogoud"],
    ['Iznogoud, tome 5', 'Des astres pour Iznogoud', 'Des astres pour Iznogoud'],
    ['Saga, Volume Five', null, ''],
    ['Scott Pilgrim vs. the World (Scott Pilgrim, Vol. 2)', null, 'Scott Pilgrim vs. the World']
  ])('%s, %s', (title, subtitle, own) => {
    expect(volumeLabel(title, subtitle, true)?.title).toBe(own)
  })

  it('takes no volume number from "3-in-1"', () => {
    expect(volumeLabel('Naruto 3-in-1', null, true)).toBeNull()
  })
})

describe('the stories of one hero', () => {
  it('stay apart when an edition of one of them is titled after the hero alone', () => {
    const miller = (id: number, title: string, subtitle: string | null, editionTitle: string, readers: number): Work => ({
      id: `OL${id}W`, title, subtitle, authors: ['Frank Miller'], authorKeys: new Set(['frank miller']), year: 1988, editions: 1, readers,
      coverId: null, editionCoverId: null, series: [], position: null, span: null, kind: 'comic', editionTitle
    })
    const groups = groupWorks([
      miller(1, 'The Dark Knight returns', null, 'Batman', 205),
      miller(2, 'Batman', 'year one', 'Batman Year One', 121),
      miller(3, 'Batman', 'Year One', 'Batman', 114),
      miller(4, 'Year One', null, 'Year One', 5)
    ])
    expect(groups.map((group) => [group.title, group.works.length])).toEqual([['The Dark Knight returns', 1], ['Batman: year one', 3]])
  })

  it('are not looked for under the name of the hero alone', async () => {
    const miller = { author_name: ['Frank Miller'], subject: ['Comic books, strips, etc.'] }
    const { service } = books({
      'key:/works/OL1W': { docs: [work(1, 'The Dark Knight returns', { ...miller, editions: { docs: [{ title: 'Batman' }] } })] },
      '/works/OL1W/editions.json': { entries: ['Batman', 'Batman: the Dark Knight Returns'].map((title) => ({ title, languages: [{ key: '/languages/eng' }] })) }
    })
    const { title, otherTitles } = await service.details('ol:OL1W')
    expect([title, ...otherTitles]).toEqual(['The Dark Knight returns', 'Batman: the Dark Knight Returns'])
  })
})

describe('the volumes of a comic', () => {
  it('are named without how the book is bound', async () => {
    const nemo = (n: number) => work(n, `Little Nemo In Slumberland HC Volume ${n}`, { author_name: ['Winsor McCay'], subject: ['Comic books, strips, etc.'] })
    const { hits } = await books({ 'q=little nemo': { docs: [nemo(1), nemo(2)] } }).service.search('little nemo')
    expect(hits.map((hit) => hit.title)).toEqual(['Little Nemo In Slumberland'])
  })

  it('keep their own titles when another entry puts the title after the name of the series', async () => {
    const blacksad = (id: number, title: string, more: object) => work(id, title, { author_name: ['Juan Díaz Canales'], subject: ['Comic books, strips', 'series:Blacksad'], ...more })
    const first = blacksad(1, 'Blacksad, tome 1', { subtitle: 'Quelque part entre les ombres' })
    const tag = { subtitle: 'Arctic-Nation', series_name: ['Blacksad Arctic-Nation'] }
    const { service } = books({
      'key:/works/OL1W': { docs: [first] },
      'q=title:("Blacksad")': { docs: [first, blacksad(2, 'Blacksad, tome 2', { subtitle: 'Arctic-Nation' }), blacksad(3, 'Blacksad Arctic-Nation, tome 2', tag)] }
    })
    const { volumes } = await service.details('ol:OL1W')
    expect(volumes?.map((volume) => volume.title)).toEqual(['Quelque part entre les ombres', 'Arctic-Nation'])
  })

  const entry = (id: number, title: string, author: string): Work => ({
    id: `OL${id}W`, title, subtitle: null, authors: [author], authorKeys: new Set([author]), year: 1950, editions: 1, readers: 1,
    coverId: null, editionCoverId: null, series: [], position: null, span: null, kind: 'comic', editionTitle: null
  })

  it('are one series when it went from one team of authors to the next', () => {
    const groups = groupWorks([entry(1, 'Spirou et Fantasio, tome 1', 'André Franquin'), entry(2, 'Spirou et Fantasio, tome 33', 'Tome'), entry(3, 'Spirou et Fantasio, tome 34', 'Tome')])
    expect(groups).toHaveLength(1)
    expect(groups[0]!.authors.sort()).toEqual(['André Franquin', 'Tome'])
  })

  it('stay two series when both have the same volume, or a name of one word', () => {
    expect(groupWorks([entry(1, 'Black Science, tome 1', 'A'), entry(2, 'Black Science, tome 1', 'B')])).toHaveLength(2)
    expect(groupWorks([entry(1, 'Invincible, tome 1', 'A'), entry(2, 'Invincible, tome 2', 'B')])).toHaveLength(2)
  })

  it('start at the first one known when the catalog misses all the early ones', () => {
    expect(fillVolumes([33, 35])).toEqual([33, 34, 35])
    expect(fillVolumes([3, 5])).toEqual([1, 2, 3, 4, 5])
  })
})
