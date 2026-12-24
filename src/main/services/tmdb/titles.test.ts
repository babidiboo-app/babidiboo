import { describe, expect, it } from 'vitest'
import { isLatinText, languageOf, pickPoster, pickTitle, showsOriginal } from './titles'

describe('isLatinText', () => {
  it('accepts Latin letters with accents, ß, œ, ñ, É', () => {
    for (const t of ['Dune', 'Amélie', 'Élite', 'El Niño', 'Straße', 'Œuvre', 'Ñandú', 'Þór', 'Łódź', 'Å'])
      expect(isLatinText(t), t).toBe(true)
  })

  it('ignores digits, spaces and punctuation', () => {
    for (const t of ['1917', '2012', 'Spider-Man: No Way Home', '8 Mile', '!!!', '', '  ']) expect(isLatinText(t), t).toBe(true)
  })

  it('refuses other alphabets, even mixed with Latin or digits', () => {
    for (const t of ['千と千尋の神隠し', 'Маша и Медведь', 'Re:ゼロ', '기생충', 'الأسد', 'Ελλάδα', 'Ben-Hur 벤허', '2046 二〇四六', 'שלום'])
      expect(isLatinText(t), t).toBe(false)
  })
})

describe('pickTitle', () => {
  it('takes the original title when asked and when it is Latin', () => {
    expect(pickTitle('Le Voyage', 'The Journey', true)).toBe('The Journey')
    expect(pickTitle('Amélie', "Le Fabuleux Destin d'Amélie Poulain", true)).toBe("Le Fabuleux Destin d'Amélie Poulain")
  })

  it('takes the app-language title when the original is not Latin', () => {
    expect(pickTitle('Spirited Away', '千と千尋の神隠し', true)).toBe('Spirited Away')
    expect(pickTitle('Masha and the Bear', 'Маша и Медведь', true)).toBe('Masha and the Bear')
  })

  it('takes the app-language title when everything should be in it', () => {
    expect(pickTitle('Le Voyage de Chihiro', 'Sen to Chihiro', false)).toBe('Le Voyage de Chihiro')
  })

  it('never answers nothing when only one of them exists', () => {
    expect(pickTitle(undefined, 'Original', false)).toBe('Original')
    expect(pickTitle('Ui', undefined, true)).toBe('Ui')
    expect(pickTitle('Ui', '  ', true)).toBe('Ui')
    expect(pickTitle(undefined, undefined, true)).toBe('')
  })
})

describe('showsOriginal', () => {
  it('is true only for the setting on and a Latin original', () => {
    expect(showsOriginal(true, 'Dune')).toBe(true)
    expect(showsOriginal(false, 'Dune')).toBe(false)
    expect(showsOriginal(true, '千と千尋の神隠し')).toBe(false)
    expect(showsOriginal(true, undefined)).toBe(false)
  })
})

describe('pickPoster', () => {
  const p = (file_path: string, iso_639_1: string | null, vote_count: number, vote_average = 5) => ({ file_path, iso_639_1, vote_count, vote_average })

  it('takes the most voted poster in the original language', () => {
    expect(pickPoster([p('/a', 'en', 3), p('/b', 'en', 40), p('/c', null, 90), p('/d', 'fr', 500)], 'en')).toBe('/b')
  })

  it('breaks a tie by the average vote', () => {
    expect(pickPoster([p('/a', 'en', 4, 5.1), p('/b', 'en', 4, 6.2)], 'en')).toBe('/b')
  })

  it('takes the most voted poster without text when there is none in that language', () => {
    expect(pickPoster([p('/a', 'fr', 500), p('/b', null, 2), p('/c', null, 8)], 'en')).toBe('/c')
  })

  it('takes the most voted of any language when there is neither', () => {
    expect(pickPoster([p('/a', 'fr', 5), p('/b', 'de', 9)], 'en')).toBe('/b')
  })

  it('answers nothing for an empty list or entries without a file', () => {
    expect(pickPoster([], 'en')).toBeNull()
    expect(pickPoster([{ file_path: '', iso_639_1: 'en' }], 'en')).toBeNull()
  })
})

describe('languageOf', () => {
  it('gives the two letters of a TMDB locale', () => {
    expect(languageOf('fr-FR')).toBe('fr')
    expect(languageOf('en-US')).toBe('en')
  })
})
