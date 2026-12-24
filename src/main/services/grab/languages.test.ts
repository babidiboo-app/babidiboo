import { describe, expect, it } from 'vitest'
import type { LanguageRequest } from '@shared/types'
import { sameRequest, subtitlesLacking, subtitlesOf, unlikelyLanguages } from './languages'

const req = (musts: LanguageRequest['audio'][number]['lang'][], playsFirst = musts[0]!, nice: LanguageRequest['audio'][number]['lang'][] = []): LanguageRequest => ({
  audio: [...musts.map((lang) => ({ lang, need: 'must' as const })), ...nice.map((lang) => ({ lang, need: 'nice' as const }))],
  playsFirst,
  subtitles: []
})

describe('unlikelyLanguages', () => {
  const sites = new Set(['en', 'fr'])

  it('says nothing for one or two must-haves the film or the sites speak', () => {
    expect(unlikelyLanguages(req(['original']), 'ja', sites)).toBeNull()
    expect(unlikelyLanguages(req(['en', 'fr']), 'en', sites)).toBeNull()
    expect(unlikelyLanguages(req(['en'], 'en', ['it', 'de']), 'en', sites)).toBeNull()
  })

  it('three or more must-haves: keeps the one that plays first and the next, makes the rest nice to have', () => {
    const w = unlikelyLanguages(req(['en', 'fr', 'es', 'de'], 'fr'), 'en', sites)
    expect(w).toMatchObject({ reason: 'many', keep: ['fr', 'en'], languages: ['es', 'de'] })
    expect(w?.suggestion).toEqual({ ...req(['en', 'fr'], 'fr'), audio: [...req(['en', 'fr']).audio, { lang: 'es', need: 'nice' }, { lang: 'de', need: 'nice' }] })
  })

  it('three must-haves with an original the app cannot name: nothing it could make nice to have, so no warning', () => {
    expect(unlikelyLanguages(req(['en', 'fr', 'original']), null, sites)).toBeNull()
    expect(unlikelyLanguages(req(['en', 'fr', 'original']), 'it', sites)).toMatchObject({ reason: 'many', languages: ['it'], keep: ['en', 'fr'] })
  })

  it('a must-have neither the film’s nor any site’s language is rare; unknown film language or sites judge nothing', () => {
    expect(unlikelyLanguages(req(['en', 'it'], 'en'), 'en', sites)).toMatchObject({ reason: 'rare', languages: ['it'], keep: ['en'] })
    expect(unlikelyLanguages(req(['it']), 'it', sites)).toBeNull()
    expect(unlikelyLanguages(req(['it']), null, sites)).toBeNull()
    expect(unlikelyLanguages(req(['it']), 'en', new Set())).toBeNull()
  })

  it('the original, when the app can name it, counts as that language: never rare itself', () => {
    expect(unlikelyLanguages(req(['original', 'de']), 'it', sites)).toMatchObject({ reason: 'rare', languages: ['de'], keep: ['it'] })
  })
})

describe('subtitlesOf', () => {
  it.each([
    ['Film.2020.1080p.VOSTFR', ['fr'], false],
    ['Film.2020.1080p.SUBFRENCH', ['fr'], false],
    ['Pelicula.2020.VOSE.1080p', ['es'], false],
    ['Film 2020 1080p ENG SUB', ['en'], false],
    ['Film.2020.Sub.ITA.1080p', ['it'], false],
    ['Film.2020.NLSubs.1080p', ['nl'], false],
    ['Film.2020.1080p.MULTi-SUBS', [], true],
    ['Film.2020.1080p.WEB-DL.FRENCH', [], false]
  ])('%s', (name, stated, multi) => {
    expect(subtitlesOf(name)).toEqual({ stated, multi })
  })

  it('a name silent about subtitles, or giving several, lacks nothing', () => {
    expect(subtitlesLacking('Film.2020.1080p.WEB-DL', ['en'])).toEqual([])
    expect(subtitlesLacking('Film.2020.1080p.MULTISUB', ['en'])).toEqual([])
    expect(subtitlesLacking('Film.2020.1080p.VOSTFR', ['en', 'fr'])).toEqual(['en'])
  })
})

it('sameRequest ignores order, not needs', () => {
  expect(sameRequest(req(['en', 'fr']), { ...req(['fr', 'en']), playsFirst: 'en' })).toBe(true)
  expect(sameRequest(req(['en', 'fr']), req(['en'], 'en', ['fr']))).toBe(false)
})
