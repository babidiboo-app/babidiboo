import { describe, expect, it } from 'vitest'
import { rankResults, titleFit, typoNeighbours, withoutShortWords } from './rank'

describe('titleFit', () => {
  it('treats "spiderman" and "Spider-Man" as the same word', () => {
    expect(titleFit('spiderman', ['Spider-Man: Homecoming'])).toBe(1)
    expect(titleFit('Spider-Man', ['Spiderman'])).toBe(0)
    expect(titleFit('spider man', ['The Amazing Spider-Man'])).toBe(1)
  })

  it('folds accents and case', () => {
    expect(titleFit('amelie', ['Amélie'])).toBe(0)
    expect(titleFit('SEIGNEUR', ['Le Seigneur des anneaux'])).toBe(1)
  })

  it('matches a name in any of the titles given', () => {
    expect(titleFit('seigneur', ['The Lord of the Rings', 'Le Seigneur des anneaux'])).toBe(1)
    expect(titleFit('seigneur des anneaux', ['The Lord of the Rings', 'Le Seigneur des anneaux : Le Retour du roi'])).toBe(1)
    expect(titleFit('the lord of the rings', ['Le Seigneur des anneaux', 'The Lord of the Rings'])).toBe(0)
  })

  it('does not read the glue of "d\'une" or "l\'été" as a word', () => {
    expect(titleFit('dune', ["La Revanche d'une blonde", 'Legally Blonde'])).toBe(2)
    expect(titleFit('dune', ['La Revanche d’une blonde'])).toBe(2)
    expect(titleFit('ete', ["L'Été dernier"])).toBe(1)
    expect(titleFit("d'une", ["La Revanche d'une blonde"])).toBe(1)
    expect(titleFit('xmen', ['X-Men'])).toBe(0)
  })

  it('ranks a match inside a word, a typo, and a non-match, lower', () => {
    expect(titleFit('man', ['Batman'])).toBe(2)
    expect(titleFit('lord rings', ['The Lord of the Rings'])).toBe(2)
    expect(titleFit('spidreman', ['Spider-Man: Homecoming'])).toBe(3)
    expect(titleFit('le seigneur des aneaux', ['Le Seigneur des anneaux'])).toBe(3)
    expect(titleFit('le saigneur des aneaux', ['Le Seigneur des anneaux'])).toBe(4)
    expect(titleFit('dune', ['Something Else'])).toBe(5)
    expect(titleFit('', ['Dune'])).toBe(5)
    expect(titleFit('dune', [undefined])).toBe(5)
  })

  it('forgives no typo in a short name, and never another number', () => {
    expect(titleFit('nums', ['Numb'])).toBe(5)
    expect(titleFit('meteor', ['Meteora'])).toBe(1)
    expect(titleFit('meteora', ['Meteor'])).toBe(5)
    expect(titleFit('rocky iii', ['Rocky II'])).toBe(5)
    expect(titleFit('harry poter part 2', ['Harry Potter and the Deathly Hallows: Part 1'])).toBe(5)
  })
})

describe('rankResults', () => {
  const rows = [
    { id: 1, titles: ['Spiderman'], votes: 0 },
    { id: 2, titles: ['Neukölln Spiderman'], votes: 3 },
    { id: 3, titles: ['Spider-Man'], votes: 19000 },
    { id: 4, titles: ['Spider-Man: Homecoming'], votes: 24000 },
    { id: 5, titles: ['Peter Parker, the Web'], votes: 90000 },
    { id: 6, titles: ['Batman'], votes: 50000 }
  ]

  it('puts the best fits first, the most voted first among them, and weak matches last', () => {
    expect(rankResults(rows, 'spiderman', (r) => r).map((r) => r.id)).toEqual([3, 1, 4, 2, 5, 6])
  })

  it('ranks exact, then word start, then inside a word, then off by a typo, whatever the votes', () => {
    const fits = [
      { id: 1, titles: ['Spidermen'], votes: 90000 },
      { id: 2, titles: ['Superspiderman'], votes: 50000 },
      { id: 3, titles: ['Spider-Man: Homecoming'], votes: 20000 },
      { id: 4, titles: ['Batman'], votes: 99000 },
      { id: 5, titles: ['Spider-Man'], votes: 10 }
    ]
    expect(rankResults(fits, 'spiderman', (r) => r).map((r) => r.id)).toEqual([5, 3, 2, 1, 4])
  })

  it('keeps a mistyped search\'s film above the unrelated ones', () => {
    expect(rankResults(rows, 'spidreman', (r) => r).map((r) => r.id)).toEqual([4, 3, 2, 1, 5, 6])
  })

  it('keeps TMDB order for equal results and does not touch the input', () => {
    const same = [{ id: 1, titles: ['Dune'], votes: 5 }, { id: 2, titles: ['Dune'], votes: 5 }, { id: 3, titles: ['Dune'], votes: undefined }]
    const copy = [...same]
    expect(rankResults(same, 'dune', (r) => r).map((r) => r.id)).toEqual([1, 2, 3])
    expect(same).toEqual(copy)
  })
})

describe('typoNeighbours', () => {
  const films = ['Spider-Man: No Way Home', 'Interstellar', 'Spider-Man', 'The Amazing Spider-Man 2', 'Interstellar Wars', 'Numb', 'Rocky III', 'Batman']

  it('finds the name a mistyped search meant, once, as the words of the title that are that name', () => {
    expect(typoNeighbours('Spidreman', films, [], 2)).toEqual(['Spider-Man'])
    expect(typoNeighbours('spider man no way hoem', films, [], 2)).toEqual(['Spider-Man: No Way Home'])
  })

  it('leaves out the names TMDB already answered with and the ones found without a typo', () => {
    expect(typoNeighbours('Interstelar', films, ['Interstelar', 'Interstellar Wars'], 2)).toEqual(['Interstellar'])
    expect(typoNeighbours('Interstelar', films, ['Interstellar'], 2)).toEqual([])
    expect(typoNeighbours('interstellar', films, [], 2)).toEqual([])
  })

  it('keeps the best fit first, at most the number asked', () => {
    expect(typoNeighbours('Interstelar wars', films, [], 2)).toEqual(['Interstellar Wars'])
    expect(typoNeighbours('Spidreman', ['Spider-Man', 'Spider-Men', 'Spidermann'], [], 1)).toEqual(['Spider-Man'])
  })

  it('guesses nothing when a title holds the letters as typed: the search is no typo', () => {
    expect(typoNeighbours('spiderman', ['Spider-Men', 'The Spiderman Lotto'], [], 2)).toEqual([])
    expect(typoNeighbours('spidermen', ['Spider-Man', 'The Spiderman Lotto'], [], 2)).toEqual(['Spider-Man'])
  })

  it('forgives nothing in a short name and never bends a number', () => {
    expect(typoNeighbours('nums', films, [], 2)).toEqual([])
    expect(typoNeighbours('Rocky II', films, [], 2)).toEqual([])
    expect(typoNeighbours('the amazing spidreman 3', films, [], 2)).toEqual([])
  })
})

describe('withoutShortWords', () => {
  it('drops the words of 1–3 letters, in any language', () => {
    expect(withoutShortWords('pride and prejudice')).toBe('pride prejudice')
    expect(withoutShortWords('orgueil et préjugés')).toBe('orgueil préjugés')
    expect(withoutShortWords('the lord of the rings')).toBe('lord rings')
    expect(withoutShortWords('pride & prejudice')).toBe('pride prejudice')
  })

  it('is null when there is nothing to drop or nothing would be left', () => {
    expect(withoutShortWords('up')).toBeNull()
    expect(withoutShortWords('up in it')).toBeNull()
    expect(withoutShortWords('amelie')).toBeNull()
    expect(withoutShortWords('pride prejudice')).toBeNull()
  })
})
