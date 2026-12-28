import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { BookHit, BookSearch, FoundEdition, GrabOutcome, ReleaseList } from '@shared/types'
import { fakeMain, findDialog, renderScreens } from '../../test/harness'

const novel: BookHit = { id: 'ol:OL1W', kind: 'book', title: 'Dune', authors: ['Frank Herbert'], year: 1965, coverUrl: null, mark: 'none', place: null }
const manga: BookHit = { id: 'al:30013', kind: 'manga', title: 'One Piece', authors: ['Eiichiro Oda'], year: 1997, coverUrl: null, mark: 'none', place: null }
const found = (over: Partial<FoundEdition>): FoundEdition => ({
  id: 'z', publisher: null, year: null, edition: null, reader: null, form: null, scans: null, releaseName: null, pages: null, coverUrl: null, formats: [{ id: 'z', format: 'epub', sizeBytes: 2_000_000 }], ...over
})
const added: GrabOutcome = { status: 'queued', title: 'Dune', downloadIds: [1] }

async function open(book: BookHit, handlers: Parameters<typeof fakeMain>[0] = {}, language: 'en' | 'fr' = 'en') {
  const main = fakeMain({ 'books.search': () => ({ hits: [book], complete: true }), 'grab.auto': () => added, ...handlers })
  renderScreens('books', language)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: book.title } })
  fireEvent.click(screen.getByRole('button', { name: language === 'en' ? 'Search' : 'Chercher' }))
  await screen.findAllByRole('article')
  return main
}

describe('the Books tab', () => {
  it('says that books may be missing when a catalog does not answer, and fills them in when it does', async () => {
    let answerLate!: (answer: BookSearch) => void
    const late = new Promise<BookSearch>((resolve) => (answerLate = resolve))
    let asked = 0
    await open(manga, { 'books.search': () => (asked++ === 0 ? { hits: [manga], complete: false } : late) })
    expect(screen.getByText(/Still looking/)).toBeTruthy()
    answerLate({ hits: [novel, manga], complete: true })
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2))
    expect(screen.queryByText(/Still looking/)).toBeNull()
  })

  it('never says "nothing found" of a search a catalog did not answer', async () => {
    fakeMain({ 'books.search': () => ({ hits: [], complete: false }) })
    renderScreens('books', 'en')
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'Dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(within(await screen.findByRole('alert')).getByRole('button', { name: 'Try again' })).toBeTruthy()
    expect(screen.queryByText(/Nothing found/)).toBeNull()
  })

  it('tells the whole story from its first volume', async () => {
    const place = { name: 'The Lord of the Rings', from: 1, to: 1, whole: false }
    await open(novel, {
      'books.search': () => ({ hits: [{ ...novel, place: { ...place, to: 3, whole: true } }, { ...novel, id: 'ol:OL2W', place }], complete: true })
    })
    const [whole, first] = screen.getAllByRole('article')
    expect(within(whole!).getByText('The whole story, volumes 1 to 3')).toBeTruthy()
    expect(within(first!).getByText('Volume 1 of The Lord of the Rings')).toBeTruthy()
  })

  it('Auto asks ebook or audiobook, the language, then the edition, the likely answer focused each time; going back or away sends nothing', async () => {
    const main = await open(novel, { 'grab.editions': () => [found({ publisher: 'Gollancz' })] }, 'fr')
    const auto = screen.getByRole('button', { name: /^Auto/ })
    auto.focus()
    fireEvent.click(auto)
    const dialog = await findDialog()
    expect(within(dialog).getByText('Étape 1 sur 3')).toBeTruthy()
    expect(document.activeElement?.textContent).toMatch(/^Ebook/)

    fireEvent.click(within(dialog).getByRole('button', { name: /^Livre audio/ }))
    expect(within(dialog).getByText('Étape 2 sur 3')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe('Français')
    fireEvent.click(within(dialog).getByRole('button', { name: /Retour/ }))
    expect(document.activeElement?.textContent).toMatch(/^Livre audio/)

    fireEvent.click(within(dialog).getByRole('button', { name: /^Ebook/ }))
    expect(main.payloads('grab.editions')).toEqual([])
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deutsch' }))
    expect(await within(dialog).findByText(/ebooks trouvés en allemand/)).toBeTruthy()
    expect(main.payloads('grab.editions')).toEqual([{ target: { kind: 'book', bookId: 'ol:OL1W', language: 'de' } }])
    expect(document.activeElement?.textContent).toMatch(/^EPUB/)
    fireEvent.click(within(dialog).getByRole('button', { name: /Retour/ }))
    expect(document.activeElement?.textContent).toBe('Deutsch')

    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.activeElement).toBe(auto)
    expect(main.payloads('grab.auto')).toEqual([])
  })

  it('shows an edition once with a button per format, and downloads the format pressed', async () => {
    const gollancz = found({ id: 'e', publisher: 'Gollancz', year: 2007, pages: 604, formats: [{ id: 'e', format: 'epub', sizeBytes: 2_000_000 }, { id: 'p', format: 'pdf', sizeBytes: null }] })
    const main = await open(novel, { 'grab.editions': () => [gollancz, found({ id: 'a', edition: 'Collector’s', publisher: 'Ace', year: 1990 })] })
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: /^Ebook/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    const tile = (await within(dialog).findByText('Gollancz')).closest<HTMLElement>('.ed')!
    expect(dialog.querySelectorAll('.ed')).toHaveLength(2)
    expect(within(tile).getAllByRole('button').map((button) => button.textContent)).toEqual(['EPUB2 MB', 'PDF'])
    expect(within(tile).getByText('604 pages')).toBeTruthy()
    expect(within(dialog).getByText('Ace · 1990')).toBeTruthy()

    fireEvent.click(within(tile).getByRole('button', { name: /PDF/ }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'book', bookId: 'ol:OL1W', language: 'en' }, edition: 'p' }]))
  })

  it('offers the readings of an audiobook by what is known of each, and does not call the chosen one the best copy', async () => {
    const main = await open({ ...novel, coverUrl: 'babi-img://books/ol/m/7' }, {
      'grab.editions': () => [
        found({ id: 'r', reader: 'Scott Brick', releaseName: 'Dune - Scott Brick', formats: [{ id: 'r', format: null, sizeBytes: null }] }),
        found({ id: 's', publisher: 'LibriVox', form: 'abridged', releaseName: 'Dune LibriVox Abridged', formats: [{ id: 's', format: 'mp3', sizeBytes: null }] })
      ]
    })
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: /^Audiobook/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    const brick = (await within(dialog).findByText('Read by Scott Brick')).closest<HTMLElement>('.ed')!
    expect(main.payloads('grab.editions')).toMatchObject([{ target: { language: 'en', audio: true } }])
    expect(within(brick).queryByText('Dune - Scott Brick')).toBeNull()
    const other = within(dialog).getByText('LibriVox').closest<HTMLElement>('.ed')!
    expect(other.querySelector('b')!.textContent).toBe('LibriVox')
    for (const said of ['Reader not stated', 'Shortened', 'Dune LibriVox Abridged']) expect(within(other).getByText(said)).toBeTruthy()

    fireEvent.click(within(brick).getByRole('button', { name: 'Audiobook' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { language: 'en', audio: true }, edition: 'r' }]))
    await screen.findByText('Added “Dune”.')
  })

  it('shows the cover of the book when the one of an edition is not there', async () => {
    await open({ ...novel, coverUrl: 'babi-img://books/ol/m/7' }, { 'grab.editions': () => [found({ publisher: 'Ace', coverUrl: 'babi-img://books/zl/gone' })] })
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: /^Ebook/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    const tile = (await within(dialog).findByText('Ace')).closest<HTMLElement>('.ed')!
    expect(tile.querySelector('img')!.getAttribute('src')).toBe('babi-img://books/zl/gone')
    fireEvent.error(tile.querySelector('img')!)
    await waitFor(() => expect(tile.querySelector('img')?.getAttribute('src')).toBe('babi-img://books/ol/m/7'))
  })

  it.each([
    ['nothing is found', () => []],
    ['the search fails', () => Promise.reject(new Error('down'))]
  ])('still offers the best copy when %s', async (_when, editions) => {
    const main = await open(novel, { 'grab.editions': editions })
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: /^Ebook/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    const best = await within(dialog).findByRole('button', { name: 'Download the best copy' })
    expect(document.activeElement).toBe(best)
    fireEvent.click(best)
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'book', language: 'en' } }]))
    expect(main.payloads('grab.auto')[0]).not.toMatchObject({ edition: expect.anything() })
  })

  it('the page of a book shows its editions one language at a time, the app’s own first, the audiobooks apart', async () => {
    const edition = { publisher: null, year: null, format: null, isbn: null, pages: null, coverUrl: null }
    await open(novel, {
      'books.details': () => ({ ...novel, otherTitles: [], description: null, volumes: null }),
      'books.editions': () => ({
        editions: [
          { ...edition, title: 'Der Wüstenplanet', language: 'de', publisher: 'Heyne' },
          { ...edition, title: 'Dune (Ace)', language: 'en', publisher: 'Ace', year: 1990, format: 'Paperback', pages: 535 },
          { ...edition, title: 'Dune, unsaid', language: null },
          { ...edition, title: 'Dune, aloud', language: null, format: 'Audio CD', publisher: 'Macmillan Audio' }
        ],
        more: 0
      })
    })
    fireEvent.click(within(screen.getByRole('article')).getAllByRole('button', { name: /Dune/ })[0]!)
    const ace = (await screen.findByText('Ace')).closest<HTMLElement>('.ed')!
    expect(within(ace).getByText('1990 · Paperback')).toBeTruthy()
    expect(within(ace).getByText('535 pages')).toBeTruthy()
    const languages = within(screen.getByRole('group', { name: /editions/i })).getAllByRole('button')
    expect(languages.map((button) => [button.textContent, button.getAttribute('aria-pressed')])).toEqual([
      ['English', 'true'],
      ['Audiobooks', 'false'],
      ['Deutsch', 'false'],
      [expect.any(String), 'false']
    ])
    fireEvent.click(languages[1]!)
    expect(screen.getByText('Macmillan Audio')).toBeTruthy()
    expect(screen.queryByText('Ace')).toBeNull()
  })

  it('Interactive asks the language, then lists format, language, size and source in plain words', async () => {
    const list: ReleaseList = {
      target: { kind: 'book', bookId: 'ol:OL1W', language: 'en' }, title: 'Dune', bestId: 'z', waiting: [], sites: [], filters: null,
      rows: (['z', 't'] as const).map((id) => ({
        id, media: 'book', source: id === 'z' ? 'zlibrary' : 'torrent', qualityLabel: id === 'z' ? 'EPUB' : '', codec: null, guessedCodec: null, qualityPips: 0,
        smallerFile: false, becomesMp3: false, sizeBytes: 2_000_000, languages: ['en'], languageGuess: null, resolution: null, missingMust: [], trust: id === 'z' ? null : 'popular',
        trustPips: 2, best: id === 'z', downloaded: false, version: null, rawName: id === 'z' ? 'Dune' : 'Dune.Retail', site: id === 'z' ? 'Z-Library' : 'SomeSite',
        ...(id === 'z' ? { printing: { publisher: 'Ace', year: 2010, edition: null, pages: 604, coverUrl: 'babi-img://books/zl/a' } } : {})
      }))
    }
    const main = await open(novel, { 'releases.list': () => list })
    fireEvent.click(screen.getByRole('button', { name: /^Interactive/ }))
    fireEvent.click(within(await findDialog()).getByRole('button', { name: /English/ }))
    await screen.findByText('EPUB')
    expect(main.payloads('releases.list')).toMatchObject([{ target: { kind: 'book', bookId: 'ol:OL1W', language: 'en' } }])
    const [fromLibrary, fromTorrent] = [...document.querySelectorAll<HTMLElement>('.shop-r')]
    expect(within(fromLibrary!).getByText('Z-Library')).toBeTruthy()
    expect(within(fromLibrary!).getByText('2 MB')).toBeTruthy()
    expect(within(fromLibrary!).getByText('Ace · 2010')).toBeTruthy()
    expect(fromLibrary!.querySelector('img')!.getAttribute('src')).toBe('babi-img://books/zl/a')
    expect(within(fromTorrent!).getByText('Format not stated')).toBeTruthy()
    expect(within(fromTorrent!).getByText('Dune.Retail')).toBeTruthy()
    fireEvent.click(within(fromLibrary!).getByRole('button', { name: /Details/ }))
    expect(fromLibrary!.textContent).toContain('604 pages')
  })

  it('offers the scans of a volume by name, before its ebook', async () => {
    const main = await open(manga, {
      'grab.editions': () => [
        found({ id: 's', scans: 'plain', releaseName: 'One Piece (Digital)', formats: [{ id: 's', format: null, sizeBytes: null }] }),
        found({ id: 'z', publisher: 'VIZ' })
      ],
      'books.details': () => ({ ...manga, otherTitles: [], description: null, volumes: [{ number: 1, title: null, coverUrl: null, mark: 'none' as const }, { number: 2, title: null, coverUrl: null, mark: 'none' as const }] })
    })
    fireEvent.click(screen.getByRole('button', { name: /^Auto|^Open it/ }))
    const first = (await screen.findByText('Volume 1')).closest<HTMLElement>('.ep')!
    fireEvent.click(within(first).getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    const tile = (await within(dialog).findByText('Scanned pages')).closest<HTMLElement>('.ed')!
    expect(within(tile).getByText('One Piece (Digital)')).toBeTruthy()
    fireEvent.click(within(tile).getByRole('button', { name: 'Scan' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'bookVolume', volume: 1, language: 'en' }, edition: 's' }]))
  })

  it('Auto on a series opens its page instead of downloading it; there one volume or all of them can be taken', async () => {
    const main = await open(manga, {
      'grab.editions': () => [],
      'books.details': () => ({
        ...manga, otherTitles: [], description: null,
        volumes: [1, 2].map((number) => ({ number, title: null, coverUrl: null, mark: 'none' as const }))
      })
    })
    fireEvent.click(screen.getByRole('button', { name: /^Auto|^Open it/ }))
    const second = (await screen.findByText('Volume 2')).closest<HTMLElement>('.ep')!
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.payloads('grab.auto')).toEqual([])

    fireEvent.click(within(second).getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    expect(within(dialog).getByText('Step 1 of 2')).toBeTruthy()
    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Download the best copy' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'bookVolume', bookId: 'al:30013', volume: 2, language: 'en' } }]))

    fireEvent.click(screen.getByRole('button', { name: /Whole series|Download every volume/ }))
    fireEvent.click(within(await findDialog()).getByRole('button', { name: /English/ }))
    await waitFor(() => expect(main.payloads('grab.auto').at(-1)).toMatchObject({ target: { kind: 'bookSeries', bookId: 'al:30013', language: 'en' } }))
  })
})
