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

  it('Auto asks the language first, the app’s own on top, and sends the one chosen; cancelling sends nothing', async () => {
    const main = await open(novel, {}, 'fr')
    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    let dialog = await findDialog()
    expect(document.activeElement?.textContent).toContain('Français')
    fireEvent.keyDown(document, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(main.payloads('grab.auto')).toEqual([])

    fireEvent.click(screen.getByRole('button', { name: /^Auto/ }))
    dialog = await findDialog()
    fireEvent.click(within(dialog).getByRole('button', { name: /Deutsch/ }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'book', bookId: 'ol:OL1W', language: 'de' } }]))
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
    fireEvent.click(within(await findDialog()).getByRole('button', { name: /English/ }))
    await waitFor(() => expect(main.payloads('grab.auto')).toMatchObject([{ target: { kind: 'bookVolume', bookId: 'al:30013', volume: 2, language: 'en' } }]))

    fireEvent.click(screen.getByRole('button', { name: /Whole series|Download every volume/ }))
    fireEvent.click(within(await findDialog()).getByRole('button', { name: /English/ }))
    await waitFor(() => expect(main.payloads('grab.auto').at(-1)).toMatchObject({ target: { kind: 'bookSeries', bookId: 'al:30013', language: 'en' } }))
  })
})
