import { describe, expect, it } from 'vitest'
import { applyFilters, jsonPathValue } from './filters'

const run = (input: string, ...filters: { name: string; args?: string | string[] }[]) => applyFilters(input, filters, { '.Config.site': 'lime' })

describe('applyFilters', () => {
  it('chains filters left to right', () => {
    expect(run('  Hello World  ', { name: 'trim' }, { name: 'tolower' }, { name: 'replace', args: [' ', '.'] })).toBe('hello.world')
  })

  it('regexp returns the first group, or empty when nothing matches', () => {
    expect(run('Size: 700 MB', { name: 'regexp', args: 'Size: (\\d+)' })).toBe('700')
    expect(run('no size', { name: 'regexp', args: 'Size: (\\d+)' })).toBe('')
  })

  it('re_replace accepts .NET named groups and renders templates in the replacement', () => {
    expect(run('Show.S01E02', { name: 're_replace', args: ['(?<s>S\\d+)E(?<e>\\d+)', '${s}-{{ .Config.site }}-${e}'] })).toBe('Show.S01-lime-02')
  })

  it('split picks a part, negative counts from the end', () => {
    expect(run('a/b/c', { name: 'split', args: ['/', '1'] })).toBe('b')
    expect(run('a/b/c', { name: 'split', args: ['/', '-1'] })).toBe('c')
    expect(run('a/b', { name: 'split', args: ['/', '7'] })).toBe('')
  })

  it('trim with an argument removes only that character from the ends', () => {
    expect(run('--a-b--', { name: 'trim', args: '-' })).toBe('a-b')
  })

  it('prepend / append render templates', () => {
    expect(run('x', { name: 'prepend', args: '{{ .Config.site }}:' }, { name: 'append', args: '!' })).toBe('lime:x!')
  })

  it('querystring reads one parameter of a link', () => {
    expect(run('/download?id=42&name=a', { name: 'querystring', args: 'id' })).toBe('42')
  })

  it('url and html coding round-trip', () => {
    expect(run('a b&c', { name: 'urlencode' })).toBe('a%20b%26c')
    expect(run('a+b%26c', { name: 'urldecode' })).toBe('a b&c')
    expect(run('Tom &amp; Jerry &#39;x&#39;', { name: 'htmldecode' })).toBe("Tom & Jerry 'x'")
  })

  it('base64 filters handle the url-safe alphabet', () => {
    expect(run('aGk_', { name: 'base64decode' })).toBe(Buffer.from('aGk/', 'base64').toString())
    expect(run('hi', { name: 'base64encode' })).toBe('aGk')
  })

  it('dateparse falls back to the original text when it does not fit, timeago converts', () => {
    expect(run('2026-03-04', { name: 'dateparse', args: 'yyyy-MM-dd' })).toBe('2026-03-04T00:00:00.000Z')
    expect(run('garbage', { name: 'dateparse', args: 'yyyy-MM-dd' })).toBe('garbage')
  })

  it('diacritics replace, validfilename, and validate keep only the allowed words', () => {
    expect(run('Café Crème', { name: 'diacritics', args: 'replace' })).toBe('Cafe Creme')
    expect(run('a/b:c', { name: 'validfilename' })).toBe('a_b_c')
    expect(run('Movies, Games, TV', { name: 'validate', args: 'tv, movies, music' })).toBe('tv, movies')
  })

  it('an unknown filter is ignored and the chain continues', () => {
    expect(run('Abc', { name: 'frobnicate' }, { name: 'tolower' })).toBe('abc')
  })

  it('a malformed filter throws so the field can fall back', () => {
    expect(() => run('x', { name: 'jsonjoinarray', args: ['a', ','] })).toThrow()
  })
})

describe('jsonPathValue', () => {
  const root = { data: { movies: [{ title: 'A', torrents: [{ hash: 'h1' }] }] } }

  it('walks dotted paths and indexes', () => {
    expect(jsonPathValue(root, 'data.movies[0].torrents[0].hash')).toBe('h1')
    expect(jsonPathValue(root, '$.data.movies')).toEqual(root.data.movies)
  })

  it('is undefined when any step is missing or not an object', () => {
    expect(jsonPathValue(root, 'data.nothing.deeper')).toBeUndefined()
    expect(jsonPathValue(root, 'data.movies[0].title.length.x')).toBeUndefined()
    expect(jsonPathValue(null, 'a')).toBeUndefined()
  })
})
