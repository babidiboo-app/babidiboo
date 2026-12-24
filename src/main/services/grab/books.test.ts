import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BookDetails, GrabTarget } from '@shared/types'
import type { EnqueueRequest } from '../downloads/types'
import type { ZlibraryCopy } from '../zlibrary/types'
import { addHistory, makeHarness, raw, type Harness } from '@test/helpers/grab-fakes'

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
