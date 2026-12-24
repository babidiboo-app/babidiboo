import { posix, win32 } from 'node:path'
import { describe, expect, it } from 'vitest'
import { isAbsolutePath, isInside } from './paths'

describe('isAbsolutePath', () => {
  it('accepts drive and network paths on Windows', () => {
    for (const p of ['C:\\Users\\user', 'c:/Users/user', 'D:\\', '\\\\nas\\share\\Films', '\\\\?\\C:\\Films']) expect(isAbsolutePath(p, win32)).toBe(true)
  })

  it('refuses Unix, rooted-on-this-drive and relative paths on Windows', () => {
    for (const p of ['/home/user/Videos', '\\Media', 'C:Videos', 'Videos\\Movies', '', '\\\\nas']) expect(isAbsolutePath(p, win32)).toBe(false)
  })

  it('accepts only rooted paths on POSIX, and never a drive path', () => {
    expect(isAbsolutePath('/home/user', posix)).toBe(true)
    for (const p of ['C:\\Users\\user', 'Videos', '~/Videos']) expect(isAbsolutePath(p, posix)).toBe(false)
  })
})

describe('isInside', () => {
  it('works with backslashes, mixed slashes and any letter case on Windows', () => {
    expect(isInside('C:\\Users\\user\\Videos\\Movies', 'C:\\Users\\user\\Videos\\Movies\\Dune (2024)', win32)).toBe(true)
    expect(isInside('C:\\Users\\user\\Videos\\Movies', 'c:/users/user/videos/movies/Dune', win32)).toBe(true)
    expect(isInside('C:\\Users\\user\\Videos\\Movies', 'C:\\Users\\user\\Videos\\Movies', win32)).toBe(true)
  })

  it('refuses another folder, another drive, a ".." escape and a look-alike name', () => {
    const movies = 'C:\\Users\\user\\Videos\\Movies'
    expect(isInside(movies, 'C:\\Users\\user\\Videos\\Movies2', win32)).toBe(false)
    expect(isInside(movies, 'D:\\Users\\user\\Videos\\Movies\\x', win32)).toBe(false)
    expect(isInside(movies, `${movies}\\..\\..\\Secret`, win32)).toBe(false)
    expect(isInside(movies, 'C:\\Windows', win32)).toBe(false)
  })

  it('accepts a folder whose name merely starts with two dots', () => {
    expect(isInside('/m', '/m/..hidden/x', posix)).toBe(true)
    expect(isInside('C:\\m', 'C:\\m\\..hidden\\x', win32)).toBe(true)
    expect(isInside('/m', '/m/../x', posix)).toBe(false)
  })
})
