import { describe, expect, it } from 'vitest'
import { LANGUAGES } from '../types/settings'
import { buildResources, leafKeys, resources } from './resources'

const placeholders = (text: string) => [...text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)].map((m) => m[1]).sort()

describe('translation files', () => {
  it('exist for every app language and nothing else', () => {
    expect(Object.keys(resources).sort()).toEqual([...LANGUAGES].sort())
  })

  it('have the same namespaces in every language', () => {
    const en = Object.keys(resources.en!).sort()
    expect(en).toContain('common')
    for (const language of LANGUAGES) expect(Object.keys(resources[language]!).sort()).toEqual(en)
  })

  const others = LANGUAGES.filter((l) => l !== 'en')
  const tags = (text: string) => [...text.matchAll(/<\/?\d+>/g)].map((m) => m[0])

  for (const namespace of Object.keys(resources.en ?? {})) {
    for (const lang of others) {
      it(`${namespace}: ${lang} has exactly the en keys`, () => {
        const en = leafKeys(resources.en![namespace]).sort()
        expect(leafKeys(resources[lang]![namespace]).sort()).toEqual(en)
      })

      it(`${namespace}: every ${lang} value is a non-empty string with the same {{placeholders}} and <n> tags as en`, () => {
        for (const key of leafKeys(resources.en![namespace])) {
          const get = (l: string) =>
            key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], resources[l]![namespace])
          const en = get('en')
          const other = get(lang)
          expect(typeof en, `en ${namespace}:${key}`).toBe('string')
          expect(typeof other, `${lang} ${namespace}:${key}`).toBe('string')
          expect((en as string).trim(), `en ${namespace}:${key}`).not.toBe('')
          expect((other as string).trim(), `${lang} ${namespace}:${key}`).not.toBe('')
          expect(placeholders(other as string), `${lang} ${namespace}:${key}`).toEqual(placeholders(en as string))
          expect(tags(other as string), `${lang} ${namespace}:${key}`).toEqual(tags(en as string))
        }
      })
    }
  }
})

describe('leafKeys', () => {
  it('walks nested objects into dotted paths', () => {
    expect(leafKeys({ a: 'x', b: { c: 'y', d: { e: 'z' } } })).toEqual(['a', 'b.c', 'b.d.e'])
  })

  it('treats arrays as leaves so they cannot hide keys', () => {
    expect(leafKeys({ list: ['a', 'b'] })).toEqual(['list'])
  })
})

describe('buildResources', () => {
  it('groups files by language and namespace', () => {
    const r = buildResources({ './locales/en/common.json': { a: 'x' }, './locales/fr/movies.json': { b: 'y' } })
    expect(r).toEqual({ en: { common: { a: 'x' } }, fr: { movies: { b: 'y' } } })
  })

  it('refuses files outside the layout instead of dropping them', () => {
    expect(() => buildResources({ './locales/common.json': {} })).toThrow(/locales\/<language>/)
  })
})
