import { join, win32, posix } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import { createEventBus } from '../../app/events'
import { createSecretStore } from './secrets'
import { createSettingsService, platformDefaults } from './index'

describe('platformDefaults', () => {
  it('puts the folders under the OS videos, music and documents folders', () => {
    expect(platformDefaults({ videos: '/v', music: '/m', documents: '/d' }, posix).folders).toEqual({ movies: '/v/Movies', tv: '/v/TV Shows', music: '/m', books: '/d/Books' })
  })

  it('uses the separator of the system it runs on by default', () => {
    expect(platformDefaults({ videos: join('/v'), music: join('/m'), documents: join('/d') }).folders).toEqual({
      movies: join('/v', 'Movies'),
      tv: join('/v', 'TV Shows'),
      music: join('/m'),
      books: join('/d', 'Books')
    })
  })

  it('starts in English, whatever the OS locale is', () => {
    expect(platformDefaults({ videos: '/v', music: '/m', documents: '/d' }).language).toBe('en')
  })

  it('writes Windows paths with backslashes on Windows', () => {
    const { folders } = platformDefaults({ videos: 'C:\\Users\\user\\Videos', music: 'C:\\Users\\user\\Music', documents: 'C:\\Users\\user\\Documents' }, win32)
    expect(folders).toEqual({
      movies: 'C:\\Users\\user\\Videos\\Movies',
      tv: 'C:\\Users\\user\\Videos\\TV Shows',
      music: 'C:\\Users\\user\\Music',
      books: 'C:\\Users\\user\\Documents\\Books'
    })
  })

  it('turns forward slashes from the OS into backslashes on Windows', () => {
    const { folders } = platformDefaults({ videos: 'D:/Media/Videos', music: 'D:/Media/Music', documents: 'D:/Docs' }, win32)
    expect(folders).toEqual({ movies: 'D:\\Media\\Videos\\Movies', tv: 'D:\\Media\\Videos\\TV Shows', music: 'D:\\Media\\Music', books: 'D:\\Docs\\Books' })
  })
})

function serviceFor(pathApi: typeof win32 | typeof posix, defaults: ReturnType<typeof platformDefaults>) {
  const db = createTestDb()
  const secrets = createSecretStore(db, { available: () => false, encrypt: (p) => new TextEncoder().encode(p), decrypt: (d) => new TextDecoder().decode(d) })
  const settings = createSettingsService({ db, events: createEventBus(), secrets, defaults, pathApi })
  return { db, settings }
}

const windowsDefaults = () =>
  platformDefaults({ videos: 'C:\\Users\\user\\Videos', music: 'C:\\Users\\user\\Music', documents: 'C:\\Users\\user\\Documents' }, win32)

function store(db: ReturnType<typeof createTestDb>, folders: unknown): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('folders', JSON.stringify(folders))
}

describe('stored folders on Windows', () => {
  // Also an upgrade: these rows were saved before the books folder existed.
  it('keeps Windows folders a user chose, drive or network share, and adds the default books folder', () => {
    const { db, settings } = serviceFor(win32, windowsDefaults())
    store(db, { movies: 'D:\\Films', tv: '\\\\nas\\share\\Series', music: 'C:\\Users\\user\\Music' })
    expect(settings.get().folders).toEqual({
      movies: 'D:\\Films',
      tv: '\\\\nas\\share\\Series',
      music: 'C:\\Users\\user\\Music',
      books: 'C:\\Users\\user\\Documents\\Books'
    })
  })

  it('falls back to the default for a Unix path copied from another computer', () => {
    const { db, settings } = serviceFor(win32, windowsDefaults())
    store(db, { movies: '/home/user/Videos/Movies', tv: 'D:\\Series', music: '/home/user/Music', books: '/home/user/Books' })
    expect(settings.get().folders).toEqual({
      movies: 'C:\\Users\\user\\Videos\\Movies',
      tv: 'D:\\Series',
      music: 'C:\\Users\\user\\Music',
      books: 'C:\\Users\\user\\Documents\\Books'
    })
  })

  it('does not take a path rooted on the current drive, or a relative one, for a folder', () => {
    const { db, settings } = serviceFor(win32, windowsDefaults())
    store(db, { movies: '\\Media\\Movies', tv: 'Series', music: 'C:Music' })
    expect(settings.get().folders).toEqual(windowsDefaults().folders)
  })

  it('rejects such a path when the user sets it, and stores a good one the Windows way', () => {
    const { settings } = serviceFor(win32, windowsDefaults())
    expect(() => settings.update({ folders: { movies: '/home/user/Movies' } })).toThrow(/full path/)
    expect(() => settings.update({ folders: { tv: 'Series' } })).toThrow(/full path/)
    expect(settings.update({ folders: { movies: 'E:/Films/' } }).folders.movies).toBe('E:\\Films')
    expect(settings.get().folders.movies).toBe('E:\\Films')
  })
})

describe('stored folders on Linux and macOS', () => {
  it('falls back to the default for a Windows path copied from another computer', () => {
    const { db, settings } = serviceFor(posix, platformDefaults({ videos: '/home/user/Videos', music: '/home/user/Music', documents: '/home/user/Documents' }, posix))
    store(db, { movies: 'C:\\Users\\user\\Videos\\Movies', tv: '/mnt/series', music: 'D:/Music' })
    expect(settings.get().folders).toEqual({
      movies: '/home/user/Videos/Movies',
      tv: '/mnt/series',
      music: '/home/user/Music',
      books: '/home/user/Documents/Books'
    })
  })
})

describe('languages', () => {
  const posixDefaults = () => platformDefaults({ videos: '/v', music: '/m', documents: '/d' }, posix)

  it('are the original version, English subtitles, and a question before Auto for a new user', () => {
    const { settings } = serviceFor(posix, posixDefaults())
    expect(settings.get().languages).toEqual({
      audio: [{ lang: 'original', need: 'must' }],
      playsFirst: 'original',
      subtitles: ['en'],
      askBeforeAuto: true,
      extraLanguages: 'ask'
    })
  })

  it('asks what to do about an unsure video format for a new user, and for one whose saved quality predates the setting', () => {
    const { db, settings } = serviceFor(posix, posixDefaults())
    expect(settings.get().quality.unsure).toBe('ask')
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('quality', JSON.stringify({ video: { mode: 'custom' } }))
    expect(settings.get().quality.unsure).toBe('ask')
    settings.update({ quality: { unsure: 'best' } })
    expect(settings.get().quality.unsure).toBe('best')
    expect(settings.get().quality.video.mode).toBe('custom')
  })

  it('keeps the languages the user chose, and quality with them', () => {
    const { settings } = serviceFor(posix, posixDefaults())
    settings.update({ languages: { audio: [{ lang: 'fr', need: 'must' }, { lang: 'en', need: 'nice' }], playsFirst: 'fr', subtitles: [] } })
    expect(settings.get().languages).toMatchObject({ audio: [{ lang: 'fr', need: 'must' }, { lang: 'en', need: 'nice' }], playsFirst: 'fr', subtitles: [], askBeforeAuto: true })
    expect(settings.get().quality.video.resolution).toEqual({ movies: '1080p', tv: '1080p' })
  })

  it('refuses a language played first that is not among the spoken ones', () => {
    const { settings } = serviceFor(posix, posixDefaults())
    expect(() => settings.update({ languages: { audio: [{ lang: 'fr', need: 'must' }] } })).toThrow(/Languages/)
    expect(settings.get().languages.playsFirst).toBe('original')
  })
})

describe('torrent settings', () => {
  const linux = () => serviceFor(posix, platformDefaults({ videos: '/v', music: '/m', documents: '/d' }))

  it('warn about a missing VPN by default', () => {
    expect(linux().settings.get().torrent).toEqual({ vpnWarning: true })
  })

  it('an older install, which stored settings before this key existed, reads the defaults for it', () => {
    const { db, settings } = linux()
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('downloadMethod', JSON.stringify('torrent'))
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('seeding', JSON.stringify({ mode: 'off', hiddenCapLossyGB: 2, hiddenCapLosslessGB: 5 }))
    expect(settings.get()).toMatchObject({ downloadMethod: 'torrent', torrent: { vpnWarning: true }, books: { askZlibraryLogin: true } })
  })

  it('keeps "never show this again"', () => {
    const { settings } = linux()
    settings.update({ torrent: { vpnWarning: false } })
    expect(settings.get().torrent).toEqual({ vpnWarning: false })
    settings.update({ torrent: { vpnWarning: true } })
    expect(settings.get().torrent).toEqual({ vpnWarning: true })
  })

  it('loads a row saved by a version that still had the torrent proxy, without the proxy, and saves over it', () => {
    const { db, settings } = linux()
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('torrent', JSON.stringify({ vpnWarning: false, socksProxy: '10.64.0.1:1080' }))
    expect(settings.get().torrent).toEqual({ vpnWarning: false })
    settings.update({ torrent: { vpnWarning: true } })
    expect(db.prepare("SELECT value FROM settings WHERE key = 'torrent'").get()).toEqual({ value: '{"vpnWarning":true}' })
  })
})

describe('content sites window', () => {
  const linux = () => serviceFor(posix, platformDefaults({ videos: '/v', music: '/m', documents: '/d' }))

  it('is still to show for someone whose setup ended before the window existed', () => {
    const { db, settings } = linux()
    db.prepare('INSERT INTO settings (key, value) VALUES (?, ?)').run('downloadMethod', JSON.stringify('torrent'))
    expect(settings.get().contentSitesOffered).toBe(false)
  })

  it('never shows after a fresh setup: finishing setup marks it offered', () => {
    const { settings } = linux()
    expect(settings.completeSetup({ downloadMethod: 'torrent' }).contentSitesOffered).toBe(true)
    expect(settings.get().contentSitesOffered).toBe(true)
  })
})
