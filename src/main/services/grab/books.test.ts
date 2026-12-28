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
  place: null,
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
  pages: null,
  coverUrl: null,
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

  it('calls on the backup sites only when nothing was found', async () => {
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    await h.grab.auto(dune)
    expect(h.backupSearches).toEqual([])
    h.results = () => []
    h.backupResults = () => [raw('Dune by Frank Herbert epub', 7)]
    expect(await h.grab.auto(dune)).toMatchObject({ status: 'queued' })
    expect(nameOf(h.enqueued.at(-1)!.release)).toBe('Dune by Frank Herbert epub')
  })

  it('lists no torrent that states no language for another language than English', async () => {
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80), raw('Frank Herbert - Dune (1965) FRENCH epub', 5)]
    const names = async (language: string) => (await h.grab.list({ ...dune, language } as GrabTarget)).rows.map((row) => row.rawName)
    expect(await names('fr')).toEqual(['Frank Herbert - Dune (1965) FRENCH epub'])
    expect(await names('en')).toEqual(['Frank Herbert - Dune (1965) epub'])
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

describe('the title in the wanted language', () => {
  const FRENCH = "Les hommes qui n'aimaient pas les femmes"
  const SPANISH = 'Cien años de soledad'
  const ask = (language: string, audio = false) => ({ kind: 'book', bookId: 'ol:dune', language, ...(audio ? { audio } : {}) }) as GrabTarget
  const listed = async (target: GrabTarget) => (await h.grab.list(target)).rows.map((row) => row.rawName)
  const solitude = (over: Partial<BookDetails> = {}) =>
    h.books.set('ol:dune', details({ title: SPANISH, authors: ['Gabriel García Márquez'], titlesIn: { en: ['One Hundred Years of Solitude'], es: [SPANISH], fr: ['Cent ans de solitude'] }, ...over }))

  it('is asked first, in no more searches than without it', async () => {
    const larsson = { title: 'Män som hatar kvinnor', authors: ['Stieg Larsson'], otherTitles: ['The Girl with the Dragon Tattoo', 'Dragon Tattoo', 'Millennium 1', FRENCH] }
    h.books.set('ol:dune', details(larsson))
    await h.grab.auto(ask('fr'))
    const [torrents, zlibrary] = [h.searches.length, h.zlibrary.asked.length]
    expect(h.zlibrary.asked.join()).not.toContain(FRENCH)

    h.searches.length = h.zlibrary.asked.length = 0
    h.books.set('ol:dune', details({ ...larsson, titlesIn: { en: ['The Girl with the Dragon Tattoo'], fr: [FRENCH] } }))
    await h.grab.auto(ask('fr'))
    expect(h.zlibrary.asked[0]).toBe(`${FRENCH} Larsson`)
    expect(h.zlibrary.asked).toContain('Män som hatar kvinnor')
    expect([h.searches.length, h.zlibrary.asked.length]).toEqual([torrents, zlibrary])
  })

  it('makes a copy that states no language one in it, whatever its accents and case, and Auto still wants enough sharers', async () => {
    solitude()
    const names = ['Gabriel García Márquez - Cien años de soledad [audible]', 'Cien Años de Soledad.Audiolibro.2polopolo2', 'GABRIEL GARCIA MARQUEZ - CIEN ANOS DE SOLEDAD [audiobook]']
    h.results = () => names.map((name) => raw(name, 4))
    expect((await listed(ask('es', true))).sort()).toEqual([...names].sort())
    expect((await h.grab.auto(ask('es', true))).status).not.toBe('queued')
    expect(h.enqueued).toEqual([])

    h.results = () => [raw(names[0]!, 5)]
    expect((await h.grab.auto(ask('es', true))).status).toBe('queued')
  })

  it('changes nothing for a name that states another language', async () => {
    solitude()
    h.results = () => [raw('Gabriel García Márquez - Cien años de soledad FRENCH epub', 50), raw('Gabriel García Márquez - Cien años de soledad PORTUGUESE epub', 50)]
    expect(await listed(ask('es'))).toEqual([])
  })

  it.each([
    ['is the English one', { en: ['Dune'], fr: ['Dune'] }, 'Frank Herbert - Dune epub', 'Dune'],
    ['differs from the English one by its article', { en: ['The Hobbit'], fr: ['Le Hobbit'] }, 'Frank Herbert - Le Hobbit epub', 'The Hobbit'],
    ['is in a language the catalog does not state', { en: ['The Stranger'] }, "Frank Herbert - L'Étranger epub", "L'Étranger"],
    ['cannot be compared, the English one being unknown', { fr: ["L'Étranger"] }, "Frank Herbert - L'Étranger epub", "L'Étranger"]
  ])('says nothing of the language when it %s', async (_, titlesIn, name, title) => {
    h.books.set('ol:dune', details({ title, titlesIn }))
    h.results = () => [raw(name, 50)]
    expect(await listed(ask('fr'))).toEqual([])
  })
})

describe('the editions found', () => {
  it('knows a publisher under the names of its branches, but not another house', () => {
    const editions = groupEditions(['HarperCollins', 'HarperCollins UK', 'HarperCollins Publishers Ltd', 'Harper'].map((publisher) => copy(publisher, { publisher, year: 2009 })), [])
    expect(editions.map(({ copies }) => copies.length)).toEqual([3, 1])
  })

  it('puts copies together by book number, in either ISBN form, then by publisher and year', () => {
    const ace = { publisher: 'Ace', year: 1990 }
    const editions = groupEditions([
      copy('f', { year: null }),
      copy('a', { ...ace, identifiers: ['0441172717'] }),
      copy('b', { publisher: 'Gollancz', year: 2007, identifiers: ['B00ABCDEFG'] }),
      copy('c', { year: null, identifiers: ['9780441172719'] }),
      copy('d', ace),
      copy('e', { year: null, identifiers: ['B00ABCDEFG'] })
    ], [])
    expect(editions.map(({ publisher, year, copies }) => [publisher, year, copies.map((c) => c.id)])).toEqual([
      ['Ace', 1990, ['a', 'c', 'd']],
      ['Gollancz', 2007, ['b', 'e']],
      [null, null, ['f']]
    ])
  })

  it('is one edition with a button per format when the catalog knows its EPUB and its PDF as one printing', async () => {
    h.books.set('ol:dune', details({}))
    h.zlibrary.results = () => [
      copy('epub', { publisher: 'Ace Books', year: 2005, identifiers: ['9781101658055'], pages: 612 }),
      copy('pdf', { publisher: 'Ace', year: 2006, extension: 'pdf', identifiers: ['0441013597'], coverUrl: 'babi-img://books/zl/a' }),
      copy('smaller', { publisher: 'Ace Books', year: 2005, sizeBytes: 900_000, identifiers: ['9781101658055'] })
    ]
    expect(await h.grab.editions(dune)).toHaveLength(2)

    h = makeHarness()
    h.books.set('ol:dune', details({}))
    h.printings = [['110165805', '044101359']]
    h.zlibrary.results = () => [
      copy('epub', { publisher: 'Ace Books', year: 2005, identifiers: ['9781101658055'], pages: 612 }),
      copy('pdf', { publisher: 'Ace', year: 2006, extension: 'pdf', identifiers: ['0441013597'], coverUrl: 'babi-img://books/zl/a' })
    ]
    const editions = await h.grab.editions(dune)
    expect(editions).toMatchObject([{ publisher: 'Ace Books', pages: 612, coverUrl: 'babi-img://books/zl/a', formats: [{ id: 'epub', format: 'epub' }, { id: 'pdf', format: 'pdf' }] }])

    await h.grab.auto(dune, undefined, undefined, undefined, undefined, undefined, undefined, undefined, 'pdf')
    expect(queued().map(([name]) => name)).toEqual(['pdf'])
    expect(h.enqueued[0]!.fallbacks ?? []).toEqual([])
  })

  it('takes only copies of the chosen edition: no torrent, and nothing asked twice', async () => {
    h.books.set('ol:dune', details({}))
    const gollancz = { publisher: 'Gollancz', year: 2007 }
    h.zlibrary.results = () => [copy('ace', { publisher: 'Ace', year: 1990 }), copy('pdf', { ...gollancz, extension: 'pdf' }), copy('epub', gollancz), copy('epub2', gollancz)]
    h.results = () => [raw('Frank Herbert - Dune (1965) epub', 80)]
    const editions = await h.grab.editions(dune)
    const asked = [...h.zlibrary.asked]
    const chosen = editions.find((edition) => edition.publisher === 'Gollancz')!
    expect(chosen).toMatchObject({ year: 2007, formats: [{ format: 'epub' }, { format: 'pdf' }] })

    const outcome = await h.grab.auto(dune, undefined, undefined, undefined, undefined, undefined, undefined, undefined, chosen.id)
    expect(outcome).toMatchObject({ status: 'queued' })
    const [request] = h.enqueued
    expect([request!.release, ...request!.fallbacks!].map(nameOf)).toEqual(['epub', 'epub2'])
    expect(h.searches).toEqual([])
    expect(h.zlibrary.asked).toEqual(asked)
  })
})

describe('the scans of a manga volume', () => {
  const first: GrabTarget = { kind: 'bookVolume', bookId: 'al:berserk', volume: 1, language: 'en' }
  const auto = (edition: string) => h.grab.auto(first, undefined, undefined, undefined, undefined, undefined, undefined, undefined, edition)
  const epub = copy('epub', { title: 'Berserk, Vol. 1', author: 'Kentaro Miura', volume: 1, publisher: 'Dark Horse' })
  const pack = raw('Berserk v01-05 (Digital) (Rillant)', 41)
  const second = raw('Berserk v01-05 (Digital) (Empire)', 31)
  const coloured = raw('Berserk v01-05 (Colored Manga)', 70)
  beforeEach(() => {
    h.books.set('al:berserk', berserk(5))
    h.zlibrary.results = () => [epub]
    h.results = () => [coloured, second, pack]
  })

  it('come before the one EPUB of Z-Library, and the one chosen is taken without asking any site again', async () => {
    const editions = await h.grab.editions(first)
    expect(editions.map(({ scans, publisher, releaseName }) => scans ? [scans, releaseName] : publisher)).toEqual([['plain', pack.title], 'Dark Horse', ['coloured', coloured.title]])
    // The size of five volumes is not that of the one taken.
    expect(editions[0]!.formats).toMatchObject([{ format: null, sizeBytes: null }])
    const asked = [h.searches.length, h.zlibrary.asked.length]

    await auto(editions[0]!.formats[0]!.id)
    expect(queued()).toEqual([[pack.title, [1]]])
    expect(h.enqueued[0]!.fallbacks!.map(nameOf)).toEqual([second.title])
    expect([h.searches.length, h.zlibrary.asked.length]).toEqual(asked)
  })

  it('leave the EPUB to who chooses it', async () => {
    await h.grab.editions(first)
    const asked = [h.searches.length, h.zlibrary.asked.length]
    await auto('epub')
    expect(queued()).toEqual([['epub', [1]]])
    expect(h.enqueued[0]!.fallbacks ?? []).toEqual([])
    expect([h.searches.length, h.zlibrary.asked.length]).toEqual(asked)
  })

  it('are offered when Z-Library is down, and its copies when the torrent sites are', async () => {
    const down = (): never => {
      throw new Error('down')
    }
    h.zlibrary.results = down
    expect((await h.grab.editions(first)).map((e) => e.scans)).toEqual(['plain', 'coloured'])

    h = makeHarness()
    h.books.set('al:berserk', berserk(5))
    h.zlibrary.results = () => [epub]
    h.results = down
    expect((await h.grab.editions(first)).map((e) => e.id)).toEqual(['epub'])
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

  it('offers the copies of its only volume in Interactive, whatever its number', async () => {
    h.books.set('ol:xkcd', details({ id: 'ol:xkcd', kind: 'comic', title: 'xkcd', authors: ['Randall Munroe'], volumes: [{ number: 0, title: null, coverUrl: null, mark: 'none' }] }))
    h.results = () => [raw('xkcd - volume 0 - Randall Munroe PDF', 60)]
    const xkcd: GrabTarget = { kind: 'bookSeries', bookId: 'ol:xkcd', language: 'en' }
    const { rows } = await h.grab.list(xkcd)
    expect(rows.map((r) => [r.rawName, r.best])).toEqual([['xkcd - volume 0 - Randall Munroe PDF', true]])
    await h.grab.auto(xkcd)
    expect(queued()).toEqual([['xkcd - volume 0 - Randall Munroe PDF', [0]]])
  })

  it('stops asking Z-Library for volume after volume once it does not answer', async () => {
    h.books.set('al:berserk', berserk(5))
    h.zlibrary.results = ({ text }) => {
      if (text === 'Berserk 2') throw new Error('down')
      return text === 'Berserk 1' ? [volumeCopy(1)] : []
    }
    await h.grab.auto(series)
    expect(queued()).toEqual([['v1', [1]]])
    expect(h.zlibrary.asked).toEqual(['Berserk Miura', 'Berserk 1', 'Berserk 2'])
  })

  it('lets the files tell whether a pack is whole, for the volumes found nowhere else', async () => {
    h.books.set('al:berserk', berserk(4))
    h.zlibrary.results = ({ text }) => (text === 'Berserk 2' ? [volumeCopy(2)] : [])
    h.results = () => [raw('Berserk (2022) (Digital) (VON)', 60)]
    await h.grab.auto(series)
    expect(queued()).toEqual([['v2', [2]], ['Berserk (2022) (Digital) (VON)', [1, 3, 4]]])
  })

  it('leaves such a pack to the user when one volume alone is missing', async () => {
    h.books.set('al:berserk', berserk(2))
    h.zlibrary.results = () => [volumeCopy(1)]
    h.results = () => [raw('Berserk (2022) (Digital) (VON)', 60)]
    await h.grab.auto(series)
    expect(queued()).toEqual([['v1', [1]]])
  })

  it('asks for the manga by its artist, and never takes the novel it is drawn from', async () => {
    h.books.set('al:overlord', { ...berserk(2), id: 'al:overlord', title: 'Overlord', authors: ['Kugane Maruyama', 'Fugin Miyama'], novelists: ['Kugane Maruyama'] })
    const novel = copy('novel', { title: 'Overlord Tome 1 Le Roi Mort-Vivant', author: 'Kugane Maruyama', language: 'fr' })
    const drawn = copy('manga', { title: 'Overlord, Tome 1', author: 'Fugin Miyama', extension: 'pdf', language: 'fr' })
    h.zlibrary.results = () => [novel]
    await h.grab.auto({ kind: 'bookVolume', bookId: 'al:overlord', volume: 1, language: 'fr' }).catch(() => {})
    expect(h.zlibrary.asked[0]).toBe('Overlord Miyama')
    expect(queued()).toEqual([])
    h.zlibrary.results = () => [novel, drawn]
    await h.grab.auto({ kind: 'bookVolume', bookId: 'al:overlord', volume: 1, language: 'fr' })
    expect(queued()).toEqual([['manga', [1]]])
  })

  it('takes one volume out of a pack when it is found nowhere else, and never another volume', async () => {
    h.books.set('al:berserk', berserk(5))
    h.zlibrary.results = () => [volumeCopy(2)]
    h.results = () => [raw('Berserk v01-05 (Digital) (cbz)', 60)]
    await h.grab.auto({ kind: 'bookVolume', bookId: 'al:berserk', volume: 3, language: 'en' })
    expect(queued()).toEqual([['Berserk v01-05 (Digital) (cbz)', [3]]])
  })
})
