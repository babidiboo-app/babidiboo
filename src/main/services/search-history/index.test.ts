import { describe, expect, it } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import { SEARCH_HISTORY_CAP } from '@shared/types'
import { createSearchHistory } from '.'

describe('search history', () => {
  it('lists newest first', () => {
    const h = createSearchHistory(createTestDb())
    h.add('movies', 'dune')
    h.add('movies', 'alien')
    expect(h.add('movies', 'heat')).toEqual(['heat', 'alien', 'dune'])
    expect(h.list('movies')).toEqual(['heat', 'alien', 'dune'])
  })

  it('keeps one entry per search whatever its capitals and spaces, moved to the top with the latest spelling', () => {
    const h = createSearchHistory(createTestDb())
    h.add('movies', 'dune')
    h.add('movies', 'alien')
    expect(h.add('movies', '  DUNE   part  two ')).toEqual(['DUNE part two', 'alien', 'dune'])
    expect(h.add('movies', 'Dune')).toEqual(['Dune', 'DUNE part two', 'alien'])
  })

  it('ignores an empty search', () => {
    const h = createSearchHistory(createTestDb())
    expect(h.add('tv', '   ')).toEqual([])
  })

  it('keeps each tab apart', () => {
    const h = createSearchHistory(createTestDb())
    h.add('movies', 'dune')
    h.add('tv', 'the bear')
    h.add('music', 'numb linkin park')
    h.add('tv', 'dune')
    expect(h.list('movies')).toEqual(['dune'])
    expect(h.list('tv')).toEqual(['dune', 'the bear'])
    expect(h.list('music')).toEqual(['numb linkin park'])
    expect(h.remove('tv', 'DUNE')).toEqual(['the bear'])
    expect(h.list('movies')).toEqual(['dune'])
  })

  it(`keeps at most ${SEARCH_HISTORY_CAP} per tab, dropping the oldest, and never trims another tab`, () => {
    const h = createSearchHistory(createTestDb())
    h.add('music', 'kept')
    for (let i = 1; i <= SEARCH_HISTORY_CAP + 5; i++) h.add('movies', `movie ${i}`)
    const movies = h.list('movies')
    expect(movies).toHaveLength(SEARCH_HISTORY_CAP)
    expect(movies[0]).toBe(`movie ${SEARCH_HISTORY_CAP + 5}`)
    expect(movies.at(-1)).toBe('movie 6')
    expect(h.list('music')).toEqual(['kept'])
  })

  it('searching an old one again saves it from the cap', () => {
    const h = createSearchHistory(createTestDb(), 3)
    h.add('movies', 'a')
    h.add('movies', 'b')
    h.add('movies', 'c')
    h.add('movies', 'a')
    expect(h.add('movies', 'd')).toEqual(['d', 'a', 'c'])
  })

  it('removes only the one asked for, any capitals; removing an unknown one changes nothing', () => {
    const h = createSearchHistory(createTestDb())
    h.add('movies', 'Dune')
    h.add('movies', 'alien')
    expect(h.remove('movies', 'dune')).toEqual(['alien'])
    expect(h.remove('movies', 'heat')).toEqual(['alien'])
  })

  it('clear forgets every tab', () => {
    const h = createSearchHistory(createTestDb())
    h.add('movies', 'dune')
    h.add('tv', 'the bear')
    h.add('music', 'numb')
    h.clear()
    expect([h.list('movies'), h.list('tv'), h.list('music')]).toEqual([[], [], []])
  })
})
