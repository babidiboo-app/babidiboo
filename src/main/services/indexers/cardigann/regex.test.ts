import { describe, expect, it } from 'vitest'
import { toJsRegExp } from './regex'

describe('toJsRegExp', () => {
  it('translates .NET named groups', () => {
    expect('S01E02'.match(toJsRegExp('(?<season>S\\d+)', ''))?.groups?.season).toBe('S01')
  })

  it('reads .NET named blocks', () => {
    expect('a 日本 b'.replace(toJsRegExp('([\\p{IsCJKUnifiedIdeographs}\\W]+)'), '.')).toBe('a.b')
  })

  it('applies inline (?i) as a flag', () => {
    expect(toJsRegExp('(?i)abc', '').test('xABCx')).toBe(true)
  })

  it('returns an equivalent fresh expression every time (no shared lastIndex)', () => {
    const a = toJsRegExp('a', 'g')
    a.test('a')
    expect(toJsRegExp('a', 'g').lastIndex).toBe(0)
  })
})
