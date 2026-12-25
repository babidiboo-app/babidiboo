import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookDetails, GrabTarget } from '@shared/types'
import type { EnqueueRequest } from '../downloads/types'
import type { ZlibraryCopy } from '../zlibrary/types'
import { addHistory, makeHarness, raw, type Harness } from '@test/helpers/grab-fakes'
import { groupEditions } from './bookEditions'

let h: Harness
beforeEach(() => {
  h = makeHarness()
  vi.spyOn(console, 'info').mockImplementation(() => {})
})

const details = (over: Partial<BookDetails>): BookDetails => ({
  id: 'ol:dune',
  kind: 'book',
  title: 'Dune',
  authors: ['Frank Herbert'],
  year: 1965,
  coverUrl: null,
  mark: 'none',
  otherTitles: [],
  description: null,
  volumes: null,
  ...over
})

const berserk = (count: number): BookDetails =>
  details({
    id: 'al:berserk',
    kind: 'manga',
    title: 'Berserk',
    authors: ['Kentaro Miura'],
    year: 1989,
    volumes: Array.from({ length: count }, (_, i) => ({ number: i + 1, title: null, coverUrl: null, mark: 'none' as const }))
  })

const copy = (id: string, over: Partial<ZlibraryCopy> = {}): ZlibraryCopy => ({
  id,
  hash: `h${id}`,
  dl: `/dl/${id}`,
  title: 'Dune',
  author: 'Frank Herbert',
  series: null,
  volume: null,
  year: 1965,
  publisher: null,
  edition: null,
  identifiers: [],
  language: 'en',
  extension: 'epub',
  sizeBytes: 1_000_000,
  md5: null,
  ...over
})
const volumeCopy = (n: number): ZlibraryCopy => copy(`v${n}`, { title: `Berserk, Vol. ${n}`, author: 'Kentaro Miura', volume: n, extension: 'cbz' })

const dune: GrabTarget = { kind: 'book', bookId: 'ol:dune', language: 'en' }
const series: GrabTarget = { kind: 'bookSeries', bookId: 'al:berserk', language: 'en' }

const nameOf = (r: EnqueueRequest['release']): string => (r.source === 'zlibrary' ? r.id : r.source === 'torrent' ? r.rawName : r.title)
/** What was queued: the copy and the volumes taken from it. */
const queued = (): [string, (number | undefined)[]][] => h.enqueued.map((r) => [nameOf(r.release), r.items.map((i) => i.volume)])

describe('one book', () => {
  beforeEach(() => {
    h.books.set('ol:dune', details({}))
  })

  it('ranks Z-Library and torrents in one list, Z-Library first between equals, the others as next copies', async () => {
    h.zlibrary.results = () => [copy('pdf', { extension: 'pdf' }), copy('epub')]
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    expect(await h.grab.auto(dune)).toMatchObject({ status: 'queued' })
    expect(h.enqueued).toHaveLength(1)
    const [request] = h.enqueued
    expect(request).toMatchObject({ method: 'zlibrary', media: 'book', items: [{ kind: 'book', bookId: 'ol:dune', title: 'Dune', year: 1965 }] })
    expect([request!.release, ...request!.fallbacks!].map(nameOf)).toEqual(['epub', 'Frank Herbert - Dune (1965) epub', 'pdf'])
  })

  it('keeps a torrent among the next copies however many Z-Library has, since they all share one daily limit', async () => {
    h.zlibrary.results = () => ['a', 'b', 'c', 'd', 'e', 'f'].map((id) => copy(id))
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    await h.grab.auto(dune)
    expect(h.enqueued[0]!.fallbacks!.map(nameOf)).toEqual(['b', 'c', 'd', 'Frank Herbert - Dune (1965) epub'])
  })

  it('takes an EPUB torrent over a PDF on Z-Library', async () => {
    h.zlibrary.results = () => [copy('pdf', { extension: 'pdf' })]
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    await h.grab.auto(dune)
    expect(h.enqueued[0]).toMatchObject({ method: 'torrent', release: { source: 'torrent' } })
  })

  it('still finds the torrent when Z-Library is out of reach', async () => {
    h.zlibrary.results = () => {
      throw new Error('blocked')
    }
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    await h.grab.auto(dune)
    expect(queued()).toEqual([['Frank Herbert - Dune (1965) epub', [undefined]]])
  })

  it('takes neither another language, another book, a collection in one file, nor a torrent nobody shares', async () => {
    h.zlibrary.results = () => [
      copy('french', { language: 'fr' }),
      copy('other', { title: 'Dune Messiah' }),
      copy('all', { title: 'Dune: The Complete Collection' })
    ]
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 0)]
    expect((await h.grab.auto(dune)).status).not.toBe('queued')
    expect(h.enqueued).toEqual([])
  })
})

describe('the editions found', () => {
  it('puts copies together by book number, in either ISBN form, then by publisher and year', () => {
    const ace = { publisher: 'Ace', year: 1990 }
    const editions = groupEditions([
      copy('a', { ...ace, identifiers: ['0441172717'] }),
      copy('b', { publisher: 'Gollancz', year: 2007, identifiers: ['B00ABCDEFG'] }),
      copy('c', { year: null, identifiers: ['9780441172719'] }),
      copy('d', ace),
      copy('e', { year: null, identifiers: ['B00ABCDEFG'] }),
      copy('f', { year: null })
    ])
    expect(editions.map(({ publisher, year, ids }) => [publisher, year, ids])).toEqual([
      ['Ace', 1990, ['a', 'c', 'd']],
      ['Gollancz', 2007, ['b', 'e']],
      [null, null, ['f']]
    ])
  })

  it('takes only copies of the chosen edition: no torrent, and nothing asked twice', async () => {
    h.books.set('ol:dune', details({}))
    const gollancz = { publisher: 'Gollancz', year: 2007 }
    h.zlibrary.results = () => [copy('ace', { publisher: 'Ace', year: 1990 }), copy('pdf', { ...gollancz, extension: 'pdf' }), copy('epub', gollancz)]
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    const editions = await h.grab.editions(dune)
    const asked = [...h.zlibrary.asked]
    const chosen = editions.find((edition) => edition.publisher === 'Gollancz')!
    expect(chosen).toMatchObject({ year: 2007, copies: 2 })

    const outcome = await h.grab.auto(dune, undefined, undefined, undefined, undefined, undefined, undefined, undefined, chosen.id)
    expect(outcome).toMatchObject({ status: 'queued' })
    const [request] = h.enqueued
    expect([request!.release, ...request!.fallbacks!].map(nameOf)).toEqual(['epub', 'pdf'])
    expect(h.searches).toEqual([])
    expect(h.zlibrary.asked).toEqual(asked)
  })
})

describe('an audiobook', () => {
  const aloud: GrabTarget = { kind: 'book', bookId: 'ol:dune', language: 'en', audio: true }
  beforeEach(() => {
    h.books.set('ol:dune', details({}))
    h.zlibrary.results = () => [copy('epub')]
  })

  it('takes only copies by the chosen reader, from torrents, and asks no site twice', async () => {
    const brick = 'Frank Herbert - Dune read by Scott Brick [Audiobook] MP3'
    h.results = () => [raw('Frank Herbert - Dune read by Simon Vance [Audiobook] M4B', 90), raw(brick, 20)]
    const readings = await h.grab.editions(aloud)
    expect(readings.map((reading) => reading.reader).sort()).toEqual(['Scott Brick', 'Simon Vance'])
    const asked = h.searches.length
    expect(h.searches.every((q) => q.media === 'audiobook')).toBe(true)

    const chosen = readings.find((reading) => reading.reader === 'Scott Brick')!
    await h.grab.auto(aloud, undefined, undefined, undefined, undefined, undefined, undefined, undefined, chosen.id)
    expect(h.enqueued).toMatchObject([{ method: 'torrent', media: 'book', release: { rawName: brick }, items: [{ kind: 'book', bookId: 'ol:dune', audio: true }] }])
    expect(h.enqueued[0]!.fallbacks ?? []).toEqual([])
    expect(h.searches).toHaveLength(asked)
    expect(h.zlibrary.asked).toEqual([])
  })

  it('takes the whole text read before a shortened or acted one, whatever their sharers', async () => {
    h.results = () => [
      raw('Frank Herbert - Dune (Abridged) [Audiobook]', 900),
      raw('Frank Herbert - Dune BBC [Dramatised]', 800),
      raw('Frank Herbert - Dune [Audiobook]', 5)
    ]
    await h.grab.auto(aloud)
    expect(queued().map(([name]) => name)).toEqual(['Frank Herbert - Dune [Audiobook]'])
  })

  it('is not "already downloaded" because the text is, nor the text because of it', async () => {
    h.results = ({ media }) => [raw(media === 'audiobook' ? 'Frank Herbert - Dune [Audiobook]' : 'Frank Herbert - Dune (1965) epub', 50)]
    addHistory(h.db, { kind: 'book', bookId: 'ol:dune', volume: null })
    expect((await h.grab.auto(dune)).status).toBe('needsChoice')
    expect((await h.grab.auto(aloud)).status).toBe('queued')

    h.db.prepare('DELETE FROM history').run()
    addHistory(h.db, { kind: 'book', bookId: 'ol:dune', volume: null, audio: true })
    expect((await h.grab.auto(aloud)).status).toBe('needsChoice')
    expect((await h.grab.auto(dune)).status).toBe('queued')
  })
})

describe('a series', () => {
  it('takes the biggest pack, the next one for what it lacks, then the last volume from Z-Library', async () => {
    h.books.set('al:berserk', berserk(8))
    h.results = () => [raw('Berserk v01-05 (Digital) (cbz)', 60), raw('Berserk v04-07 (Digital) (cbz)', 90)]
    h.zlibrary.results = ({ text }) => (text === 'Berserk 8' ? [volumeCopy(8)] : [])
    await h.grab.auto(series)
    expect(queued()).toEqual([
      ['Berserk v01-05 (Digital) (cbz)', [1, 2, 3, 4, 5]],
      ['Berserk v04-07 (Digital) (cbz)', [6, 7]],
      ['v8', [8]]
    ])
    expect(h.searches.every((q) => q.content?.includes('anime'))).toBe(true)
  })

  it('asks for only the missing volumes, in the pack that holds more', async () => {
    h.books.set('al:berserk', berserk(4))
    for (const volume of [1, 2]) addHistory(h.db, { kind: 'book', bookId: 'al:berserk', volume })
    h.results = () => [raw('Berserk v01-04 (Digital) (cbz)', 60)]
    expect(await h.grab.auto(series)).toMatchObject({ status: 'needsChoice', prompt: { kind: 'partly', have: 2, total: 4 } })
    await h.grab.auto(series, 'missing')
    expect(queued()).toEqual([['Berserk v01-04 (Digital) (cbz)', [3, 4]]])
  })

  it('stops asking Z-Library for volume after volume once it does not answer', async () => {
    h.books.set('al:berserk', berserk(5))
    h.zlibrary.results = ({ text }) => {
      if (text === 'Berserk 2') throw new Error('down')
      return text === 'Berserk 1' ? [volumeCopy(1)] : []
    }
    await h.grab.auto(series)
    expect(queued()).toEqual([['v1', [1]]])
    expect(h.zlibrary.asked).toEqual(['Berserk', 'Berserk 1', 'Berserk 2'])
  })

  it('takes one volume out of a pack when it is found nowhere else, and never another volume', async () => {
    h.books.set('al:berserk', berserk(5))
    h.zlibrary.results = () => [volumeCopy(2)]
    h.results = () => [raw('Berserk v01-05 (Digital) (cbz)', 60)]
    await h.grab.auto({ kind: 'bookVolume', bookId: 'al:berserk', volume: 3, language: 'en' })
    expect(queued()).toEqual([['Berserk v01-05 (Digital) (cbz)', [3]]])
  })
})
