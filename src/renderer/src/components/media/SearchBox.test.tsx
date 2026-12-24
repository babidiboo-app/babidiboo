import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { SearchKind } from '@shared/types'
import { fakeMain, movieHit, renderScreens } from '../../test/harness'
import { suggest, SUGGESTIONS_SHOWN } from './SearchBox'

afterEach(cleanup)

describe('suggest', () => {
  const history = ['dune part two', 'alien', 'the dune collection', 'Dune', 'heat']

  it('an empty box suggests nothing', () => {
    expect(suggest(history, '  ')).toEqual([])
    expect(suggest(history, '')).toEqual([])
  })

  it('shows at most a screenful', () => {
    const many = Array.from({ length: 20 }, (_, i) => `movie ${i}`)
    expect(suggest(many, 'movie')).toEqual(many.slice(0, SUGGESTIONS_SHOWN))
  })

  it('what starts with the typed text comes first, then what contains it, any capitals, newest first in each', () => {
    expect(suggest(history, 'DUNE')).toEqual(['dune part two', 'Dune', 'the dune collection'])
    expect(suggest(history, 'dune  part')).toEqual(['dune part two'])
  })

  it('forgives typos: "fleeb" still finds Fleabag', () => {
    expect(suggest(['alien', 'Fleabag', 'heat'], 'fleeb')).toEqual(['Fleabag'])
    expect(suggest(['Fleabag'], 'flaebag')).toEqual(['Fleabag'])
    expect(suggest(['The Lord of the Rings'], 'lord of teh rings')).toEqual(['The Lord of the Rings'])
  })

  it('ranks a match starting with the typed text above a fuzzy one', () => {
    expect(suggest(['bleak house', 'fleabag', 'flea market'], 'flea')).toEqual(['fleabag', 'flea market', 'bleak house'])
    expect(suggest(['the fleabag special', 'fleabag', 'fleabg'], 'fleaba')).toEqual(['fleabag', 'the fleabag special', 'fleabg'])
  })

  it('ignores accents both ways', () => {
    expect(suggest(['Amélie', 'alien'], 'amel')).toEqual(['Amélie'])
    expect(suggest(['amelie'], 'AMÉLIE')).toEqual(['amelie'])
  })

  it('gibberish matches nothing', () => {
    expect(suggest(history, 'zzz')).toEqual([])
    expect(suggest([...history, 'Fleabag'], 'qxvwjk')).toEqual([])
  })
})

/** The Movies screen with a fake history store that records what it was asked. */
function moviesWithHistory(start: Partial<Record<SearchKind, string[]>> = {}) {
  const past: Record<string, string[]> = { movies: [], tv: [], music: [], ...start }
  const main = fakeMain({
    'movies.search': () => [movieHit()],
    'tv.search': () => [],
    'searchHistory.list': ({ kind }) => past[kind]!,
    'searchHistory.add': ({ kind, query }) => (past[kind] = [query, ...past[kind]!.filter((q) => q.toLowerCase() !== query.toLowerCase())]),
    'searchHistory.remove': ({ kind, query }) => (past[kind] = past[kind]!.filter((q) => q.toLowerCase() !== query.toLowerCase()))
  })
  return { main, past }
}

const box = () => screen.getByRole('combobox', { name: 'Search for a movie' }) as HTMLInputElement
const options = () => screen.queryAllByRole('option').map((o) => o.textContent)

/** Puts the cursor in the box and types `typed`, then waits for the suggestions. */
async function focusBox(typed: string) {
  fireEvent.focus(box())
  fireEvent.change(box(), { target: { value: typed } })
  await screen.findByRole('listbox', { name: 'Recent searches' })
}

describe('search box history', () => {
  it('remembers each search in its own tab and suggests it when the box is used again', async () => {
    const { main } = moviesWithHistory()
    renderScreens('movies')
    fireEvent.focus(box())
    fireEvent.change(box(), { target: { value: ' dune ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Dune')
    await waitFor(() => expect(main.payloads('searchHistory.add')).toEqual([{ kind: 'movies', query: 'dune' }]))

    fireEvent.change(box(), { target: { value: 'du' } })
    await waitFor(() => expect(options()).toEqual(['dune']))
    expect(box().getAttribute('aria-expanded')).toBe('true')
    expect(main.payloads('searchHistory.list')).toEqual([{ kind: 'movies' }])
  })

  it('clicking into an empty box shows no suggestions until something is typed', async () => {
    const { main } = moviesWithHistory({ movies: ['dune', 'alien'] })
    renderScreens('movies')
    fireEvent.focus(box())
    fireEvent.click(box())
    await waitFor(() => expect(main.payloads('searchHistory.list')).toEqual([{ kind: 'movies' }]))
    expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
    expect(box().getAttribute('aria-expanded')).toBe('false')
    fireEvent.change(box(), { target: { value: 'a' } })
    expect(options()).toEqual(['alien'])
    fireEvent.change(box(), { target: { value: '' } })
    expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
  })

  it('suggests only past searches matching what is typed, starting-with first', async () => {
    moviesWithHistory({ movies: ['the dune collection', 'alien', 'dune part two'], tv: ['dune tv'] })
    renderScreens('movies')
    await focusBox('du')
    expect(options()).toEqual(['dune part two', 'the dune collection'])
    fireEvent.change(box(), { target: { value: 'xyz' } })
    expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
    expect(box().getAttribute('aria-expanded')).toBe('false')
  })

  it('works as an autocomplete while typing, typos and all, and a filtered row can still be picked or forgotten', async () => {
    const { main, past } = moviesWithHistory({ movies: ['alien', 'Fleabag', 'heat', 'flea market'] })
    renderScreens('movies')
    await focusBox('fleeb')
    fireEvent.change(box(), { target: { value: 'fleeb' } })
    expect(options()).toEqual(['Fleabag'])
    fireEvent.change(box(), { target: { value: 'flea' } })
    expect(options()).toEqual(['Fleabag', 'flea market'])
    fireEvent.click(within(screen.getByRole('option', { name: 'flea market' })).getByTitle('Remove “flea market” from recent searches'))
    expect(options()).toEqual(['Fleabag'])
    await waitFor(() => expect(past.movies).toEqual(['alien', 'Fleabag', 'heat']))
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(main.payloads('movies.search')).toEqual([{ query: 'Fleabag' }]))
    expect(box().value).toBe('Fleabag')
  })

  it('a click on a suggestion searches it and puts it back on top', async () => {
    const { main, past } = moviesWithHistory({ movies: ['alien', 'dune'] })
    renderScreens('movies')
    await focusBox('d')
    fireEvent.click(screen.getByRole('option', { name: 'dune' }))
    await screen.findByText('Dune')
    expect(main.payloads('movies.search')).toEqual([{ query: 'dune' }])
    expect(box().value).toBe('dune')
    await waitFor(() => expect(past.movies).toEqual(['dune', 'alien']))
    expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
  })

  it('arrows move through the suggestions and Enter searches the highlighted one', async () => {
    const { main } = moviesWithHistory({ movies: ['alien', 'dune', 'heat'] })
    renderScreens('movies')
    await focusBox('e')
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    const second = screen.getByRole('option', { name: 'dune' })
    expect(second.getAttribute('aria-selected')).toBe('true')
    expect(box().getAttribute('aria-activedescendant')).toBe(second.id)
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(box().getAttribute('aria-activedescendant')).toBeNull()
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    expect(screen.getByRole('option', { name: 'heat' }).getAttribute('aria-selected')).toBe('true')
    fireEvent.keyDown(box(), { key: 'ArrowDown' })
    fireEvent.keyDown(box(), { key: 'Enter' })
    await waitFor(() => expect(main.payloads('movies.search')).toEqual([{ query: 'alien' }]))
    expect(box().value).toBe('alien')
  })

  it('the arrows stay in the list while it is open: focus does not jump to the page', async () => {
    moviesWithHistory({ movies: ['alien'] })
    renderScreens('movies')
    box().focus()
    fireEvent.change(box(), { target: { value: 'a' } })
    await screen.findByRole('listbox', { name: 'Recent searches' })
    const event = new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
    box().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)
    expect(document.activeElement).toBe(box())
  })

  it('Escape closes the list, keeps the text, and goes no further', async () => {
    moviesWithHistory({ movies: ['dune part two'] })
    renderScreens('movies')
    const heard = vi.fn()
    document.addEventListener('keydown', heard)
    try {
      await focusBox('dune')
      expect(options()).toEqual(['dune part two'])
      fireEvent.keyDown(box(), { key: 'Escape' })
      expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
      expect(box().value).toBe('dune')
      expect(heard).not.toHaveBeenCalled()
      // With the list closed, Escape is the page's again.
      fireEvent.keyDown(box(), { key: 'Escape' })
      expect(heard).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener('keydown', heard)
    }
  })

  it('the trash can forgets that one search only, without searching or closing the list', async () => {
    const { main, past } = moviesWithHistory({ movies: ['alien', 'dune', 'heat'] })
    renderScreens('movies')
    await focusBox('e')
    const row = screen.getByRole('option', { name: 'dune' })
    fireEvent.click(within(row).getByTitle('Remove “dune” from recent searches'))
    expect(options()).toEqual(['alien', 'heat'])
    await waitFor(() => expect(past.movies).toEqual(['alien', 'heat']))
    expect(main.payloads('searchHistory.remove')).toEqual([{ kind: 'movies', query: 'dune' }])
    expect(main.payloads('movies.search')).toEqual([])
    expect(screen.getByRole('listbox', { name: 'Recent searches' })).toBeTruthy()
  })

  it('Delete forgets the highlighted search and keeps a row highlighted', async () => {
    const { main, past } = moviesWithHistory({ movies: ['alien', 'dune', 'heat'] })
    renderScreens('movies')
    await focusBox('e')
    fireEvent.keyDown(box(), { key: 'ArrowUp' })
    fireEvent.keyDown(box(), { key: 'Delete' })
    expect(options()).toEqual(['alien', 'dune'])
    expect(screen.getByRole('option', { name: 'dune' }).getAttribute('aria-selected')).toBe('true')
    await waitFor(() => expect(past.movies).toEqual(['alien', 'dune']))
    fireEvent.keyDown(box(), { key: 'Delete' })
    fireEvent.keyDown(box(), { key: 'Delete' })
    await waitFor(() => expect(past.movies).toEqual([]))
    expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
    expect(main.payloads('movies.search')).toEqual([])
  })

  it('Delete with no row highlighted edits the text as usual', async () => {
    const { main } = moviesWithHistory({ movies: ['alien'] })
    renderScreens('movies')
    await focusBox('a')
    const event = new KeyboardEvent('keydown', { key: 'Delete', bubbles: true, cancelable: true })
    box().dispatchEvent(event)
    expect(event.defaultPrevented).toBe(false)
    expect(main.payloads('searchHistory.remove')).toEqual([])
  })

  it('TV shows and Music keep their own lists', async () => {
    const { main } = moviesWithHistory({ movies: ['dune'], tv: ['the bear'], music: ['numb linkin park'] })
    renderScreens('tv')
    fireEvent.focus(screen.getByRole('combobox', { name: 'Search for a TV show' }))
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a TV show' }), { target: { value: 'bear' } })
    await screen.findByRole('option', { name: 'the bear' })
    expect(options()).toEqual(['the bear'])
    cleanup()
    renderScreens('music')
    fireEvent.focus(screen.getByRole('combobox'))
    fireEvent.change(screen.getByRole('combobox'), { target: { value: 'numb' } })
    await screen.findByRole('option', { name: 'numb linkin park' })
    expect(options()).toEqual(['numb linkin park'])
    expect(main.payloads('searchHistory.list')).toEqual([{ kind: 'tv' }, { kind: 'music' }])
  })

  it('a history that cannot be read or saved never gets in the way of searching', async () => {
    const main = fakeMain({
      'movies.search': () => [movieHit()],
      'searchHistory.list': () => Promise.reject(new Error('disk')),
      'searchHistory.add': () => Promise.reject(new Error('disk'))
    })
    renderScreens('movies')
    fireEvent.focus(box())
    fireEvent.change(box(), { target: { value: 'dune' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    await screen.findByText('Dune')
    expect(main.payloads('movies.search')).toEqual([{ query: 'dune' }])
    expect(screen.queryByRole('listbox', { name: 'Recent searches' })).toBeNull()
  })
})
