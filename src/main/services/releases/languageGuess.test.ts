import { describe, expect, it } from 'vitest'
import { guessLanguages } from './languageGuess'
import { parseTitle } from './parse'
import { languageFit, type CopySound } from './score'

const guess = (name: string, siteLanguage: string | null, originalLanguage: string | null) =>
  guessLanguages({ parsed: parseTitle(name), siteLanguage, originalLanguage })

describe('guessLanguages: what a copy that says nothing most likely speaks', () => {
  const southPark = 'South.Park.S27E01.1080p.WEB.h264-ETHEL'

  it('American show on an English-language site: probably English', () => {
    expect(guess(southPark, 'en', 'en')).toEqual([{ lang: 'en', chance: 0.93, reasons: ['original', 'site'] }])
    // A site whose language is unknown leans on the show alone.
    expect(guess(southPark, null, 'en')).toEqual([{ lang: 'en', chance: 0.93, reasons: ['original'] }])
  })

  it('the same copy on a French-language site (C411): probably French, maybe English', () => {
    expect(guess(southPark, 'fr', 'en')).toEqual([
      { lang: 'fr', chance: 0.65, reasons: ['site'] },
      { lang: 'en', chance: 0.4, reasons: ['original'] }
    ])
  })

  it('a bare MULTi: the original and a dub, French unless the site speaks another language', () => {
    expect(guess('South.Park.S27E01.MULTi.1080p.WEB.x264-G', 'en', 'en')).toEqual([
      { lang: 'en', chance: 0.97, reasons: ['multi', 'original'] },
      { lang: 'fr', chance: 0.83, reasons: ['multi'] }
    ])
    expect(guess('Film.2020.MULTi.1080p.WEB.x264-G', 'de', 'en')).toEqual([
      { lang: 'en', chance: 0.97, reasons: ['multi', 'original'] },
      { lang: 'de', chance: 0.83, reasons: ['multi', 'site'] }
    ])
  })

  it('Dual Audio: the original and an English dub, unless the site speaks another language', () => {
    // Audit 2026-12-18: Squid Game with French required took a "Dual Audio" pack, guessed French like a MULTi.
    expect(guess('Squid Game Season 1 S01 1080p Dual Audio Rip AAC5.1 10bit x265-R', null, 'ko')).toEqual([
      { lang: 'ko', chance: 0.97, reasons: ['dual', 'original'] },
      { lang: 'en', chance: 0.83, reasons: ['dual'] }
    ])
    expect(guess('Film.2020.DUAL.1080p.WEB.x264-G', 'de', 'ko')).toEqual([
      { lang: 'ko', chance: 0.97, reasons: ['dual', 'original'] },
      { lang: 'de', chance: 0.83, reasons: ['dual', 'site'] }
    ])
    expect(guess('Film.2020.Dual.Audio.1080p.WEB.x264-G', null, 'en')).toEqual([{ lang: 'en', chance: 0.97, reasons: ['dual', 'original'] }])
  })

  it('only the site to go on when the title’s language is unknown; nothing at all gives no guess', () => {
    expect(guess(southPark, 'fr', null)).toEqual([{ lang: 'fr', chance: 0.6, reasons: ['site'] }])
    expect(guess(southPark, null, null)).toEqual([])
  })

  it('no guess when the copy states its language: named, or VOSTFR (the original sound)', () => {
    expect(guess('South.Park.S27E01.FRENCH.1080p.WEB.x264-G', 'en', 'en')).toBeNull()
    expect(guess('South.Park.S27E01.MULTi.FRENCH.1080p.WEB.x264-G', 'en', 'en')).toBeNull()
    expect(guess('South.Park.S27E01.VOSTFR.1080p.WEB.x264-G', 'fr', 'en')).toBeNull()
  })
})

describe('languageFit: what a copy’s spoken languages are worth for a request', () => {
  const silent = (guess: CopySound['guess']): CopySound => ({ stated: null, multiAudio: false, guess })
  const stated = (langs: string[], multiAudio = false): CopySound => ({ stated: langs, multiAudio, guess: null })
  const must = (lang: string | null) => ({ lang, need: 'must' as const })
  const nice = (lang: string) => ({ lang, need: 'nice' as const })

  it('a must-have stated costs nothing; one only guessed costs its doubt; one stated absent is missing', () => {
    expect(languageFit([must('en')], 'en', stated(['en']))).toEqual({ fit: 0, missingMust: [] })
    expect(languageFit([must('en')], 'en', silent([{ lang: 'en', chance: 0.93, reasons: ['original'] }])).fit).toBeCloseTo(-0.042)
    expect(languageFit([must('fr')], 'fr', silent([]))).toEqual({ fit: -0.6, missingMust: [] })
    expect(languageFit([must('fr')], 'fr', stated(['de']))).toEqual({ fit: -1, missingMust: ['fr'] })
  })

  it('MULTi that names other languages may still hold one it does not name: unsure, not missing', () => {
    const fit = languageFit([must('de')], 'de', stated(['fr', 'en'], true))
    expect(fit.missingMust).toEqual([])
    expect(fit.fit).toBeCloseTo(-0.48)
  })

  it('a must-have whose language is unknown costs nothing', () => {
    expect(languageFit([must(null)], null, stated(['de']))).toEqual({ fit: 0, missingMust: [] })
  })

  it('a nice-to-have lifts the copy that has it, never more than 0.2 together, and never hides a copy', () => {
    expect(languageFit([must('en'), nice('fr')], 'en', stated(['en', 'fr'])).fit).toBeCloseTo(0.15)
    expect(languageFit([must('en'), nice('fr')], 'en', stated(['en'])).fit).toBeCloseTo(0.05)
    expect(languageFit([must('en'), nice('fr'), nice('de'), nice('it')], 'en', stated(['en', 'fr', 'de', 'it'])).fit).toBeCloseTo(0.25)
    expect(languageFit([must('en'), nice('fr')], 'en', stated(['en'])).missingMust).toEqual([])
  })

  it('the language played first counts a little when several are asked for', () => {
    const both = [must('en'), must('fr')]
    const guessed = silent([
      { lang: 'fr', chance: 0.65, reasons: ['site'] },
      { lang: 'en', chance: 0.4, reasons: ['original'] }
    ])
    expect(languageFit(both, 'fr', guessed).fit).toBeGreaterThan(languageFit(both, 'en', guessed).fit)
  })
})
