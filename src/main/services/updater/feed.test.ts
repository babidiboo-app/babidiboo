import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import { fixture } from '@test/helpers/http'
import { feedFileName, parseFeed, pickInstallFile, pickMacFile } from './feed'

const feedText = fixture('updater', 'latest-mac.yml')

describe('feedFileName', () => {
  it.each<[NodeJS.Platform, string, string]>([
    ['win32', 'x64', 'latest.yml'],
    ['linux', 'x64', 'latest-linux.yml'],
    ['linux', 'arm64', 'latest-linux-arm64.yml'],
    ['darwin', 'x64', 'latest-mac.yml'],
    ['darwin', 'arm64', 'latest-mac.yml']
  ])('%s %s reads %s', (platform, arch, name) => {
    expect(feedFileName(platform, arch)).toBe(name)
  })
})

describe('pickInstallFile', () => {
  const linux = parseFeed(fixture('updater', 'latest-linux.yml'))

  it('picks the Windows installer', () => {
    expect(pickInstallFile(parseFeed(fixture('updater', 'latest.yml')), 'exe').url).toBe('babidiboo-0.2.0-setup.exe')
  })

  it.each([
    ['AppImage', 'babidiboo-0.2.0-x86_64.AppImage'],
    ['deb', 'babidiboo-0.2.0-amd64.deb'],
    ['rpm', 'babidiboo-0.2.0-x86_64.rpm'],
    ['pacman', 'babidiboo-0.2.0-x64.pacman']
  ] as const)('picks the %s from the one Linux feed', (kind, url) => {
    expect(pickInstallFile(linux, kind).url).toBe(url)
  })

  it('throws NOT_FOUND when the feed has no file for this install', () => {
    const noDeb = { ...linux, files: linux.files.filter((f) => !f.url.endsWith('.deb')) }
    expect(() => pickInstallFile(noDeb, 'deb')).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
  })

  it.each(['../evil.deb', 'sub/dir.deb', 'https://evil.example/a.deb', '-x.deb'])('refuses a file name that leaves the folder: %s', (url) => {
    expect(() => pickInstallFile({ ...linux, files: [{ url, sha512: 'x' }] }, 'deb')).toThrowError(expect.objectContaining({ code: 'FORBIDDEN' }))
  })
})

describe('parseFeed', () => {
  it('reads an electron-builder latest-mac.yml', () => {
    const feed = parseFeed(feedText)
    expect(feed.version).toBe('0.2.0')
    expect(feed.releaseDate).toBe('2026-10-20T09:15:00.000Z')
    expect(feed.files.map((f) => f.url)).toEqual(['babidiboo-0.2.0-x64-mac.zip', 'babidiboo-0.2.0-arm64-mac.zip', 'babidiboo-0.2.0-x64.dmg'])
    expect(feed.files[1]).toMatchObject({ size: 91234567 })
  })

  it('keeps a version that looks like a number as text', () => {
    expect(parseFeed('version: "1.0"\nfiles:\n  - url: a.zip\n    sha512: x\n').version).toBe('1.0')
  })

  it.each([
    ['not yaml at all: [', 'unreadable'],
    ['just a string', 'no object'],
    ['version: 1.0.0\n', 'no files'],
    ['version: 1.0.0\nfiles: []\n', 'empty files'],
    ['files:\n  - url: a.zip\n    sha512: x\n', 'no version'],
    ['version: 1.0.0\nfiles:\n  - url: a.zip\n', 'file without checksum'],
    ['version: 1.0.0\nfiles:\n  - url: a.zip\n    sha512: x\n    size: -4\n', 'negative size']
  ])('rejects a malformed feed (%#: %s)', (text) => {
    expect(() => parseFeed(text)).toThrow(AppError)
  })
})

describe('pickMacFile', () => {
  const feed = parseFeed(feedText)

  it('picks the zip for the processor', () => {
    expect(pickMacFile(feed, 'arm64').url).toBe('babidiboo-0.2.0-arm64-mac.zip')
    expect(pickMacFile(feed, 'x64').url).toBe('babidiboo-0.2.0-x64-mac.zip')
  })

  it('never picks the dmg', () => {
    expect(pickMacFile(feed, 'x64').url.endsWith('.zip')).toBe(true)
  })

  it('throws NOT_FOUND when the feed has no build for this processor', () => {
    const onlyArm = { ...feed, files: feed.files.filter((f) => f.url.includes('arm64')) }
    expect(() => pickMacFile(onlyArm, 'x64')).toThrowError(expect.objectContaining({ code: 'NOT_FOUND' }))
  })

  it.each(['../evil-x64-mac.zip', 'sub/dir-x64-mac.zip', 'https://evil.example/a-x64-mac.zip', '-x64-mac.zip'])(
    'refuses a file name that leaves the release folder: %s',
    (url) => {
      const bad = { ...feed, files: [{ url, sha512: 'x' }] }
      expect(() => pickMacFile(bad, 'x64')).toThrowError(expect.objectContaining({ code: 'FORBIDDEN' }))
    }
  )
})
