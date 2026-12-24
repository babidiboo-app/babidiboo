import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { MovieDetails, ShowDetails } from '@shared/types'
import { fakeMain, movieHit, renderScreens, showHit } from '../../test/harness'

const part2 = movieHit({ tmdbId: 693134, title: 'Dune: Part Two', year: '2024' })
const dune = movieHit({ tmdbId: 438631, title: 'Dune', year: '2021', mark: 'downloaded' })
const wonka = movieHit({ tmdbId: 787699, title: 'Wonka', year: '2023' })
const homeland = showHit({ tmdbId: 1407, title: 'Homeland', year: '2011', seasonCount: 0, network: '', status: '' })

const details: MovieDetails = {
  ...part2,
  genres: [{ id: 878, name: 'Science Fiction' }],
  overview: '',
  runtimeMin: 167,
  originalLanguage: 'en',
  director: [{ id: 137427, name: 'Denis Villeneuve', role: '', photoUrl: null }],
  cast: [{ id: 1190668, name: 'Timothée Chalamet', role: 'Paul Atreides', photoUrl: 'babi-img://tmdb/w185/tc.jpg' }],
  collection: null
}
const asDetails = (hit: typeof dune): MovieDetails => ({ ...hit, genres: [], overview: '', runtimeMin: null, originalLanguage: null, director: [], cast: [], collection: null })

async function openPartTwo(extra: Parameters<typeof fakeMain>[0] = {}) {
  const main = fakeMain({
    'movies.search': () => [part2],
    'movies.details': ({ tmdbId }) => (tmdbId === part2.tmdbId ? details : asDetails(tmdbId === dune.tmdbId ? dune : wonka)),
    ...extra
  })
  renderScreens('movies')
  fireEvent.change(screen.getByRole('combobox', { name: 'Search for a movie' }), { target: { value: 'dune' } })
  fireEvent.click(screen.getByRole('button', { name: 'Search' }))
  fireEvent.click(await screen.findByRole('button', { name: 'Open Dune: Part Two' }))
  await screen.findByRole('heading', { name: 'Dune: Part Two' })
  return main
}

const place = () => screen.getByTestId('place').textContent

describe('names on a details page', () => {
  it('clicking a cast member opens their page, whose cards open movies, and Back walks home', async () => {
    const main = await openPartTwo({ 'people.credits': () => ({ movies: [dune, wonka], shows: [homeland] }) })

    fireEvent.click(screen.getByRole('button', { name: /Timothée Chalamet/ }))

    await screen.findByRole('heading', { name: 'Timothée Chalamet' })
    // The name is on screen at once; the credits load after it.
    await screen.findByRole('heading', { name: 'Movies' })
    expect(main.payloads('people.credits')).toEqual([{ personId: 1190668 }])
    expect(place()).toBe('person|movies')
    expect(screen.getByText('Plays Paul Atreides in Dune: Part Two')).toBeTruthy()
    expect(screen.getByRole('heading', { name: 'TV shows' })).toBeTruthy()
    const cards = screen.getAllByRole('article')
    expect(cards.map((c) => within(c).getByRole('heading').textContent)).toEqual(['Dune (2021)', 'Wonka (2023)', 'Homeland (2011)'])
    expect(within(cards[0]!).getByText('Downloaded')).toBeTruthy()
    expect(within(cards[2]!).queryByText(/seasons?/)).toBeNull()

    fireEvent.click(within(cards[1]!).getByRole('button', { name: 'Open Wonka' }))
    await screen.findByRole('heading', { name: 'Wonka' })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Timothée Chalamet' }))
    await screen.findByRole('heading', { name: 'Timothée Chalamet' })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Dune: Part Two' }))
    await screen.findByRole('heading', { name: 'Dune: Part Two' })
    expect(place()).toBe('movie|movies')
  })

  it('a director opens their page worded by what they directed', async () => {
    const main = await openPartTwo({ 'people.credits': () => ({ movies: [dune], shows: [] }) })
    fireEvent.click(screen.getByRole('button', { name: 'Denis Villeneuve' }))
    await screen.findByText('Directed Dune: Part Two')
    await screen.findByRole('heading', { name: 'Movies' })
    expect(main.payloads('people.credits')).toEqual([{ personId: 137427 }])
    expect(screen.queryByRole('heading', { name: 'TV shows' })).toBeNull()
  })

  it('a genre opens its most popular movies, and says so when TMDB has none', async () => {
    const main = await openPartTwo({ 'movies.genre': () => [] })
    fireEvent.click(screen.getByRole('button', { name: 'Science Fiction' }))
    await screen.findByRole('heading', { name: 'Science Fiction' })
    await screen.findByText('Nothing found in this genre.')
    expect(main.payloads('movies.genre')).toEqual([{ genreId: 878 }])
  })

  it('a show page opens its creator, and its genre lists shows from the TV tab', async () => {
    const bear: ShowDetails = {
      ...showHit({ tmdbId: 136315, title: 'The Bear' }),
      overview: '',
      runtimeMin: 30,
      originalLanguage: 'en',
      genres: [{ id: 18, name: 'Drama' }],
      createdBy: [{ id: 1057655, name: 'Christopher Storer', role: '', photoUrl: null }],
      cast: [],
      seasons: []
    }
    const main = fakeMain({
      'tv.search': () => [bear],
      'tv.details': ({ tmdbId }) => (tmdbId === bear.tmdbId ? bear : { ...bear, ...homeland }),
      'tv.genre': () => [homeland],
      'people.credits': () => ({ movies: [], shows: [] })
    })
    renderScreens('tv')
    fireEvent.change(screen.getByRole('combobox', { name: 'Search for a TV show' }), { target: { value: 'bear' } })
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Open The Bear' }))
    await screen.findByRole('heading', { name: 'The Bear' })

    fireEvent.click(screen.getByRole('button', { name: 'Drama' }))
    await screen.findByRole('button', { name: 'Open Homeland' })
    expect(main.payloads('tv.genre')).toEqual([{ genreId: 18 }])
    expect(place()).toBe('genre|tv')
    fireEvent.click(screen.getByRole('button', { name: 'Open Homeland' }))
    await screen.findByRole('button', { name: 'Back to Drama' })
    fireEvent.click(screen.getByRole('button', { name: 'Back to Drama' }))
    fireEvent.click(await screen.findByRole('button', { name: 'Back to The Bear' }))
    await screen.findByRole('heading', { name: 'The Bear' })

    fireEvent.click(screen.getByRole('button', { name: 'Christopher Storer' }))
    await screen.findByText('Created The Bear')
    await waitFor(() => expect(screen.getByText('No movies or shows found for Christopher Storer.')).toBeTruthy())
  })
})
