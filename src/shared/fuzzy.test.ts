import { describe, expect, it } from 'vitest'
import { typoGap, typosToFind } from './fuzzy'

describe('typoGap', () => {
  it('forgives case, accents, punctuation, spacing and word order', () => {
    expect(typoGap('AMELIE', 'Amélie')).toBe(0)
    expect(typoGap('spiderman', 'Spider-Man')).toBe(0)
    expect(typoGap('Park, Linkin', 'Linkin Park')).toBe(0)
  })

  it('forgives a typo on a long enough name, a swap counting once', () => {
    expect(typoGap('Spidreman', 'Spider-Man')).toBe(1)
    expect(typoGap('Linkin Parc', 'Linkin Park')).toBe(1)
    expect(typoGap('Elv1s 30 #1 Hits', 'Elvis 30 #1 Hits')).toBe(1)
    expect(typoGap('Le Seigneur des anaux', 'Le Seigneur des anneaux')).toBe(2)
  })

  it('keeps short names strict', () => {
    expect(typoGap('Nums', 'Numb')).toBeNull()
    expect(typoGap('Meteora', 'Meteor')).toBeNull()
    expect(typoGap('Aliens', 'Alien')).toBeNull()
  })

  it('never bends numbers', () => {
    expect(typoGap('Rocky III', 'Rocky II')).toBeNull()
    expect(typoGap('Kill Bill Part 2', 'Kill Bill Part 1')).toBeNull()
    expect(typoGap('X-Men', 'xmen')).toBe(0)
  })
})

describe('typosToFind', () => {
  it('finds a title from the start of one of its words, typo or not', () => {
    expect(typosToFind('spiderman', 'Spider-Man: Homecoming')).toBe(0)
    expect(typosToFind('Spidreman', 'Spider-Man: Homecoming')).toBe(1)
    expect(typosToFind('Breking Bad', 'Breaking Bad')).toBe(1)
    expect(typosToFind('seigneur aneaux', 'Le Seigneur des anneaux')).toBe(1)
  })

  it('refuses short words with a typo, other numbers and no resemblance', () => {
    expect(typosToFind('nums', 'Numb')).toBeNull()
    expect(typosToFind('rocky 3', 'Rocky II')).toBeNull()
    expect(typosToFind('interstelar', 'Gravity')).toBeNull()
  })
})
