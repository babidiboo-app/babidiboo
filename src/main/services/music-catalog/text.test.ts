import { describe, expect, it } from 'vitest'
import { artistAndTitleTypos } from './search'
import { creditBeforeGuests, norm, sameName, significant, words } from './text'

describe('creditBeforeGuests', () => {
  const credit = (...parts: [name: string, joinphrase?: string][]) => parts.map(([name, joinphrase]) => ({ name, joinphrase, artist: { id: name, name } }))

  it.each([' with ', ' feat. ', ' ft. ', ' featuring '])('drops the names after "%s"', (join) => {
    expect(creditBeforeGuests(credit(['Stromae', join], ['Angel Haze']))).toBe('Stromae')
  })

  it('keeps artists who share the credit, and drops every guest', () => {
    expect(creditBeforeGuests(credit(['Simon', ' & '], ['Garfunkel', ' feat. '], ['A', ' & '], ['B']))).toBe('Simon & Garfunkel')
  })

  it('leaves a credit without guests alone, even a band with "with" in its name', () => {
    expect(creditBeforeGuests(credit(['Sleeping with Sirens']))).toBeUndefined()
    expect(creditBeforeGuests(credit(['Simon', ' & '], ['Garfunkel']))).toBeUndefined()
    expect(creditBeforeGuests(undefined)).toBeUndefined()
  })
})

describe('norm', () => {
  it('spells "&" as a joining word', () => {
    expect(norm('Simon & Garfunkel')).toBe('simon and garfunkel')
    expect(norm('Pride&Prejudice')).toBe('pride and prejudice')
  })
})

describe('sameName', () => {
  it.each([
    ['Pride & Prejudice', 'pride and prejudice'],
    ['Orgueil & Préjugés', 'orgueil et préjugés'],
    ['Pride and Prejudice', 'pride et prejudice'],
    ["Guns N' Roses", 'guns and roses'],
    ['Rosalía', 'rosalia'],
    ['U2', 'u2'],
    ['Linkin Parc', 'Linkin Park'],
    ['Elv1s 30 #1 Hits', 'Elvis 30 #1 Hits']
  ])('"%s" = "%s"', (a, b) => {
    expect(sameName(a, b)).toBe(true)
  })

  it.each([
    ['Love Me Do', 'love'],
    ['Pride & Prejudice', 'pride prejudice'],
    ['U2', 'ub40'],
    ['Up', 'it'],
    ['Pride & Prejudice', 'pride and zombies'],
    ['Nums', 'Numb'],
    ['Meteor', 'Meteora'],
    ['Rocky III', 'Rocky II'],
    ['Part 2', 'Part 1']
  ])('"%s" ≠ "%s"', (a, b) => {
    expect(sameName(a, b)).toBe(false)
  })
})

describe('significant', () => {
  it('keeps the longer words, or every word when all are short', () => {
    expect(significant(words('orgueil et préjugés'))).toEqual(['orgueil', 'prejuges'])
    expect(significant(words('AC/DC'))).toEqual(['ac', 'dc'])
  })
})

describe('artistAndTitleTypos', () => {
  it('ignores the joining word, whatever the language', () => {
    expect(artistAndTitleTypos(words('the boxer simon et garfunkel'), 'Simon & Garfunkel', 'The Boxer')).toBe(0)
    expect(artistAndTitleTypos(words('orgueil et prejuges dario marianelli'), 'Dario Marianelli', 'Pride & Prejudice')).toBeNull()
    expect(artistAndTitleTypos(words('pride and prejudice dario marianelli'), 'Dario Marianelli', 'Pride & Prejudice')).toBe(0)
  })

  it('still needs a short-named artist in full', () => {
    expect(artistAndTitleTypos(words('back in black ac dc'), 'AC/DC', 'Back in Black')).toBe(0)
    expect(artistAndTitleTypos(words('back in black'), 'AC/DC', 'Back in Black')).toBeNull()
  })

  it('counts the typos in either part, and never takes a short word for another', () => {
    expect(artistAndTitleTypos(words('numb linkin parc'), 'Linkin Park', 'Numb')).toBe(1)
    expect(artistAndTitleTypos(words('nums linkin park'), 'Linkin Park', 'Numb')).toBeNull()
  })
})
