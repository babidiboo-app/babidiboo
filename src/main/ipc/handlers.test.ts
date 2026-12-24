import { describe, expect, it } from 'vitest'
import { downloadPageUrl } from '@shared/builds'
import { resources } from '@shared/i18n/resources'
import type { UpdateStatus } from '@shared/types'
import type { Platform } from '../app/platform'
import type { Services } from '../services'
import type { UpdaterService } from '../services/updater'
import { createHandlers } from './handlers'

function setup(webRefused: string | null, updater = {} as UpdaterService) {
  const opened: string[] = []
  const platform: Platform = {
    appInfo: () => ({ name: 'babidiboo', version: '1.0.0', platform: 'linux', arch: 'x64', packaged: webRefused === null }),
    pickFolder: async () => null,
    revealPath: async () => {},
    openExternal: async (url) => void opened.push(url),
    openLogFolder: async () => {},
    webRefused
  }
  return { handlers: createHandlers({ updater } as Services, platform), opened }
}

describe('app.openExternal', () => {
  it('refuses the builds web address in a packaged build run with BABIDIBOO_NO_WEB_DOOR set', async () => {
    const { handlers, opened } = setup('BABIDIBOO_NO_WEB_DOOR is set')
    await expect(handlers['app.openExternal']({ url: downloadPageUrl() })).rejects.toMatchObject({
      code: 'FORBIDDEN',
      message: expect.stringContaining('refused (BABIDIBOO_NO_WEB_DOOR is set)')
    })
    expect(opened).toEqual([])
  })

  it('opens the account and key pages of the how-to windows in a dev run and refuses any other host', async () => {
    const { handlers, opened } = setup('not a packaged build')
    const pages = [
      'https://alldebrid.com/apikeys/',
      'https://real-debrid.com/apitoken',
      'https://www.themoviedb.org/settings/api',
      'https://fanart.tv/get-an-api-key/',
      'https://c411.org/user/integrations'
    ]
    for (const url of pages) await handlers['app.openExternal']({ url })
    await expect(handlers['app.openExternal']({ url: 'https://example.com/' })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(opened).toEqual(pages)
  })

  it("opens each service's export page of Import, Amazon's on every language's country site", async () => {
    const { handlers, opened } = setup('not a packaged build')
    const amazon = Object.values(resources).map((language) => {
      const section = language['import']?.['amazon']
      const page = section && typeof section === 'object' && 'page' in section ? section.page : null
      if (typeof page !== 'string') throw new Error('a language without import.amazon.page')
      return page
    })
    const pages = ['https://www.spotify.com/account/privacy/', 'https://www.deezer.com/account/', ...amazon]
    for (const url of pages) await handlers['app.openExternal']({ url })
    expect(opened).toEqual(pages)
  })

  it('opens the download page (the releases page on GitHub), and refuses it in a dev run', async () => {
    const packaged = setup(null)
    await packaged.handlers['app.openExternal']({ url: downloadPageUrl() })
    expect(packaged.opened).toEqual([downloadPageUrl()])

    const dev = setup('not a packaged build')
    await expect(dev.handlers['app.openExternal']({ url: downloadPageUrl() })).rejects.toMatchObject({ code: 'FORBIDDEN' })
    expect(dev.opened).toEqual([])
  })
})

describe('updates', () => {
  /** An updater that records each call as [method, argument]. */
  function fakeUpdater() {
    const calls: Array<[string, unknown]> = []
    const status: UpdateStatus = { state: 'ready', version: '0.2.0', needsPassword: true }
    const updater = {
      status: () => status,
      prompt: () => ({ kind: 'ready', version: '0.2.0', needsPassword: true }),
      start: () => {},
      nudge: () => {},
      checkNow: async (options) => void calls.push(['checkNow', options]),
      download: async (options) => void calls.push(['download', options]),
      install: async () => void calls.push(['install', undefined]),
      later: (version) => void calls.push(['later', version]),
      ignore: (version) => void calls.push(['ignore', version])
    } satisfies UpdaterService
    return { updater, calls }
  }

  it('updates.check runs one check marked as asked by the person (Settings shows it, no window)', async () => {
    const fake = fakeUpdater()
    const { handlers } = setup(null, fake.updater)
    await handlers['updates.check']({})
    expect(fake.calls).toEqual([['checkNow', { manual: true }]])
  })

  it('answers the status and the waiting window', async () => {
    const { handlers } = setup(null, fakeUpdater().updater)
    expect(await handlers['updates.status']({})).toEqual({ state: 'ready', version: '0.2.0', needsPassword: true })
    expect(await handlers['updates.prompt']({})).toEqual({ kind: 'ready', version: '0.2.0', needsPassword: true })
  })

  it('passes each window answer to the updater', async () => {
    const fake = fakeUpdater()
    const { handlers } = setup(null, fake.updater)
    await handlers['updates.download']({ fromPrompt: true })
    await handlers['updates.install']({})
    await handlers['updates.later']({ version: '0.2.0' })
    await handlers['updates.ignore']({ version: '0.2.0' })
    expect(fake.calls).toEqual([
      ['download', { fromPrompt: true }],
      ['install', undefined],
      ['later', '0.2.0'],
      ['ignore', '0.2.0']
    ])
  })
})

describe('the file manager', () => {
  const folders = { movies: '/media/Movies', tv: '/media/TV Shows', music: '/media/Music', books: '/media/Books' }
  /** Handlers whose downloads service answers revealPathOf with `placed`; records what reached the file manager. */
  function fileManager(placed: string) {
    const calls: Array<[string, string]> = []
    const platform = { revealPath: async (path: string) => void calls.push(['revealPath', path]) } as Platform
    const services = { settings: { get: () => ({ folders }) }, downloads: { revealPathOf: async () => placed } } as unknown as Services
    return { handlers: createHandlers(services, platform), calls }
  }

  it('Open folder on a finished download shows its file selected, never opens it with the folder default app', async () => {
    const movie = '/media/Movies/Dune Part Two (2024)/Dune Part Two (2024) 1080p.mkv'
    const { handlers, calls } = fileManager(movie)
    await handlers['downloads.openFolder']({ id: 1 })
    expect(calls).toEqual([['revealPath', movie]])
  })

  it('refuses a download placed outside the media folders, including through ..', async () => {
    for (const placed of ['/etc/passwd', '/media/Movies/../../etc/passwd', '/media/Movies2/x.mkv']) {
      const { handlers, calls } = fileManager(placed)
      await expect(handlers['downloads.openFolder']({ id: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' })
      expect(calls).toEqual([])
    }
  })
})
