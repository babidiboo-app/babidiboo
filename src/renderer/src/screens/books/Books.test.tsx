import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { BookHit, BookSearch, GrabOutcome, ReleaseList } from '@shared/types'
import { fakeMain, findDialog, renderScreens } from '../../test/harness'

const novel: BookHit = { id: 'ol:OL1W', kind: 'book', title: 'Dune', authors: ['Frank Herbert'], year: 1965, coverUrl: null, mark: 'none' }
const manga: BookHit = { id: 'al:30013', kind: 'manga', title: 'One Piece', authors: ['Eiichiro Oda'], year: 1997, coverUrl: null, mark: 'none' }
const added: GrabOutcome = { status: 'queued', title: 'Dune', downloadIds: [1] }

async function open(book: BookHit, handlers: Parameters<typeof fakeMain>[0] = {}, language: 'en' | 'fr' = 'en') {
  const main = fakeMain({ 'books.search': () => ({ hits: [book], complete: true }), 'grab.auto': () => added, ...handlers })
  renderScreens('books', language)
  fireEvent.change(screen.getByRole('combobox'), { target: { value: book.title } })
  fireEvent.click(screen.getByRole('button', { name: language === 'en' ? 'Search' : 'Chercher' }))
  await screen.findByRole('article')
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

  it('Auto offers the app’s language and the best copy, one press away; another language can be chosen; cancelling sends nothing', async () => {
    const main = await open(novel, {}, 'fr')
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    let dialog = await findDialog()
    expect(within(dialog).getByRole('button', { name: 'Français' }).getAttribute('aria-pressed')).toBe('true')
    expect(document.activeElement?.textContent).toBe('Télécharger')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(main.payloads('grab.auto')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: /Deutsch/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Télécharger' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'book', bookId: 'ol:OL1W', language: 'de' } }]))
    expect(main.payloads('grab.auto')[0]).not.toMatchObject({ edition: expect.anything() })
  })

  it('Auto lists the editions found and sends the one chosen; another language starts again from the best copy', async () => {
    const main = await open(novel, {
      'grab.editions': ({ target }) =>
        'language' in target && target.language === 'en' ? [{ id: 'z7', publisher: 'Gollancz', year: 2007, edition: null, reader: null, form: null, format: 'epub', copies: 2 }] : []
    })
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(await within(dialog).findByRole('button', { name: /Gollancz · 2007/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deutsch' }))
    const best = within(dialog).getByRole('button', { name: /Best available/ })
    await waitFor(() => expect(best.getAttribute('aria-pressed')).toBe('true'))
    expect(within(dialog).queryByRole('button', { name: /Gollancz/ })).toBeNull()

    fireEvent.click(within(dialog).getByRole('button', { name: 'English' }))
    fireEvent.click(await within(dialog).findByRole('button', { name: /Gollancz · 2007/ }))
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { language: 'en' }, edition: 'z7' }]))
  })

  it('Auto offers the readings of a book once Listen is chosen, the best one first, and sends the audiobook', async () => {
    const row = { publisher: null, year: null, edition: null, reader: null, form: null, format: null, copies: 1 }
    const main = await open(novel, {
      'grab.editions': ({ target }) =>
        'audio' in target && target.audio
          ? [{ ...row, id: 'reading', reader: 'Scott Brick' }, { ...row, id: 'short', publisher: 'LibriVox', form: 'abridged' }]
          : [{ ...row, id: 'text', publisher: 'Gollancz', year: 2007 }]
    })
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    const dialog = await findDialog()
    fireEvent.click(await within(dialog).findByRole('button', { name: /Gollancz/ }))
    expect(main.payloads('grab.editions')).not.toContainEqual(expect.objectContaining({ target: expect.objectContaining({ audio: true }) }))

    fireEvent.click(within(dialog).getByRole('button', { name: 'Listen' }))
    const reading = await within(dialog).findByRole('button', { name: /Scott Brick/ })
    expect(within(dialog).getByRole('button', { name: /Best available/ }).getAttribute('aria-pressed')).toBe('true')
    expect(within(dialog).getByRole('button', { name: /Reader not stated · LibriVox · Shortened/ })).toBeTruthy()
    expect(within(dialog).queryByRole('button', { name: /Gollancz/ })).toBeNull()

    fireEvent.click(reading)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'book', bookId: 'ol:OL1W', language: 'en', audio: true }, edition: 'reading' }]))
  })

  it('the page of a book lists its editions by language, the app’s own open, the audiobooks apart', async () => {
    const edition = { publisher: null, year: null, format: null, isbn: null }
    await open(novel, {
      'books.details': () => ({ ...novel, otherTitles: [], description: null, volumes: null }),
      'books.editions': () => ({
        editions: [
          { ...edition, title: 'Der Wüstenplanet', language: 'de' },
          { ...edition, title: 'Dune (Ace)', language: 'en', publisher: 'Ace', year: 1990 },
          { ...edition, title: 'Dune, unsaid', language: null },
          { ...edition, title: 'Dune, aloud', language: null, format: 'Audio CD' }
        ],
        more: 0
      })
    })
    fireEvent.click(within(screen.getByRole('article')).getAllByRole('button', { name: /Dune/ })[0]!)
    await screen.findByText('Dune (Ace)')
    const groups = [...document.querySelectorAll<HTMLDetailsElement>('details.eds')]
    expect(groups.map((group) => [group.querySelector('summary')!.textContent!.split(' (')[0], group.open])).toEqual([
      ['English', true],
      ['Audiobooks', false],
      ['Deutsch', false],
      [expect.any(String), false]
    ])
    expect(within(groups[0]!).getByText('Ace · 1990')).toBeTruthy()
  })

  it('Interactive asks the language, then lists format, language, size and source in plain words', async () => {
    const list: ReleaseList = {
      target: { kind: 'book', bookId: 'ol:OL1W', language: 'en' }, title: 'Dune', bestId: 'z', waiting: [], sites: [], filters: null,
      rows: (['z', 't'] as const).map((id) => ({
        id, media: 'book', source: id === 'z' ? 'zlibrary' : 'torrent', qualityLabel: id === 'z' ? 'EPUB' : '', codec: null, guessedCodec: null, qualityPips: 0,
        smallerFile: false, becomesMp3: false, sizeBytes: 2_000_000, languages: ['en'], languageGuess: null, resolution: null, missingMust: [], trust: id === 'z' ? null : 'popular',
        trustPips: 2, best: id === 'z', downloaded: false, version: null, rawName: 'Dune', site: id === 'z' ? 'Z-Library' : 'SomeSite'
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
    expect(within(fromTorrent!).getByText('Format not stated')).toBeTruthy()
  })

  it('Auto on a series opens its page instead of downloading it; there one volume or all of them can be taken', async () => {
    const main = await open(manga, {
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
    expect(within(dialog).queryByRole('button', { name: 'Listen' })).toBeNull()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Download' }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'bookVolume', bookId: 'al:30013', volume: 2, language: 'en' } }]))

    fireEvent.click(screen.getByRole('button', { name: /Whole series|Download every volume/ }))
    fireEvent.click(within(await findDialog()).getByRole('button', { name: /English/ }))
    await waitFor(() => expect(main.payloads('grab.auto').at(-1)).toMatchObject({ target: { kind: 'bookSeries', bookId: 'al:30013', language: 'en' } }))
  })
})
