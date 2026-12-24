import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { commonFolder } from './index'

describe('commonFolder', () => {
  it('finds the shared folder of several files on Windows', () => {
    expect(
      commonFolder('C:\\Videos\\TV\\Show\\Season 01', ['C:\\Videos\\TV\\Show\\Season 02', 'C:\\Videos\\TV\\Show\\Season 01'], win32)
    ).toBe('C:\\Videos\\TV\\Show')
  })

  it('keeps a single folder as it is', () => {
    expect(commonFolder('C:\\Videos\\Movies\\Dune', [], win32)).toBe('C:\\Videos\\Movies\\Dune')
    expect(commonFolder('/v/Movies/Dune', [], posix)).toBe('/v/Movies/Dune')
  })

  it('answers the drive root with its backslash, never a bare "C:"', () => {
    expect(commonFolder('C:\\A\\x', ['C:\\B\\y'], win32)).toBe('C:\\')
    expect(commonFolder('/a/x', ['/b/y'], posix)).toBe('/')
  })
})
