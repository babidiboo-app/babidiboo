import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { languageRequestProblem, type AudioPreference, type SpokenLanguage } from '@shared/types'
import { FakeMain, FRENCH_TRACKER, renderEn, tr } from './testkit'
import { SETTINGS_TABS, SettingsScreen, type SettingsTab } from './SettingsScreen'

let main: FakeMain

beforeEach(() => {
  main = new FakeMain()
})

const radio = (name: string, value: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!
const lastUpdate = () => main.callsTo('settings.update').at(-1)

/** Each tab's name on screen. */
const TAB_LABEL: Record<SettingsTab, string> = {
  general: tr('settings', 'tabs.general'),
  languages: tr('settings', 'tabs.languages'),
  download: tr('settings', 'tabs.download'),
  sites: tr('settings', 'sites.title'),
  quality: tr('settings', 'quality.title'),
  extras: tr('settings', 'extras.title'),
  updates: tr('settings', 'tabs.updates')
}
const tabButton = (tab: SettingsTab) => screen.getByRole('tab', { name: TAB_LABEL[tab] })

/** Opens Settings on a tab, as a person would: General first, then a click on the tab. */
async function open(tab: SettingsTab = 'general') {
  renderEn(<SettingsScreen />)
  await screen.findByRole('heading', { level: 1 })
  if (tab !== 'general') fireEvent.click(tabButton(tab))
}

describe('saving a change', () => {
  it('sends only the changed part, deeply, and keeps what main answers', async () => {
    await open('quality')
    expect(radio('res-movies', '1080p').checked).toBe(true)
    fireEvent.click(radio('res-movies', '720p'))
    expect(radio('res-movies', '720p').checked).toBe(true)
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { quality: { video: { resolution: { movies: '720p' } } } } }))
    expect(main.settings.quality.video.resolution).toEqual({ movies: '720p', tv: '1080p' })
  })

  it('goes back to what main holds and says so when the save fails', async () => {
    await open('quality')
    main.failing.set('settings.update', 'UNKNOWN')
    fireEvent.click(radio('res-movies', '720p'))
    await screen.findByText(tr('common', 'errors.generic'))
    await waitFor(() => expect(radio('res-movies', '1080p').checked).toBe(true))
    expect(radio('res-movies', '720p').checked).toBe(false)
  })

  it('says plainly when the network is the problem', async () => {
    await open()
    main.failing.set('settings.update', 'NETWORK')
    fireEvent.click(screen.getByRole('switch', { name: tr('settings', 'start.label') }))
    await screen.findByText(tr('common', 'errors.network'))
  })

  it('toggles are saved as a patch of one key', async () => {
    await open()
    const bar = main.settings.showMessageBar
    fireEvent.click(screen.getByRole('switch', { name: tr('settings', 'start.label') }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { startAtLogin: true } }))
    fireEvent.click(screen.getByRole('switch', { name: tr('settings', 'messages.label') }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { showMessageBar: !bar } }))
  })
})

describe('the Z-Library login', () => {
  it('says why a login failed, then who is logged in with today’s count, and logs out', async () => {
    await open('extras')
    const fill = (key: string, value: string) => fireEvent.change(screen.getByLabelText(tr('settings', key)), { target: { value } })
    const press = (key: string) => fireEvent.click(screen.getByRole('button', { name: tr('settings', key) }))
    await screen.findByLabelText(tr('settings', 'zlibrary.email'))
    fill('zlibrary.email', 'ada@example.org')
    fill('zlibrary.password', 'bad')
    press('zlibrary.logIn')
    await screen.findByText(tr('settings', 'zlibrary.fail.wrongLogin'))

    fill('zlibrary.password', 'good')
    press('zlibrary.logIn')
    await screen.findByText(tr('settings', 'zlibrary.loggedInAs', { email: 'ada@example.org' }))
    expect(screen.getByText(tr('settings', 'zlibrary.today', { today: 3, perDay: 10 }))).toBeTruthy()

    press('zlibrary.logOut')
    expect(((await screen.findByLabelText(tr('settings', 'zlibrary.password'))) as HTMLInputElement).value).toBe('')
    expect(main.zlibrary).toEqual({ loggedIn: false })
  })
})

describe('language', () => {
  it('reopens the list on the chosen language, selected and focused', async () => {
    await open('languages')
    const opener = () => document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!
    fireEvent.click(opener())
    fireEvent.click(await screen.findByRole('button', { name: /Français/ }))
    await waitFor(() => expect(main.settings.language).toBe('fr'))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    fireEvent.click(opener())
    const focused = document.activeElement as HTMLElement
    expect(focused.textContent).toContain('Français')
    expect(focused.classList.contains('on')).toBe(true)
  })
})

describe('titles and posters', () => {
  it('is on by default and switches to "everything in my language" and back', async () => {
    await open()
    expect(radio('titles', 'original').checked).toBe(true)
    fireEvent.click(radio('titles', 'ui'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { originalTitles: false } }))
    fireEvent.click(radio('titles', 'original'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { originalTitles: true } }))
  })
})

describe('background changes', () => {
  it('replace the choices but never wipe a key that is typed and not saved yet', async () => {
    await open()
    const box = await screen.findByLabelText(tr('settings', 'extras.tmdbKey.label'))
    fireEvent.change(box, { target: { value: 'typed-but-unsaved' } })
    main.emit('settings.changed', { ...main.settings, startAtLogin: true })
    expect(screen.getByRole<HTMLInputElement>('switch', { name: tr('settings', 'start.label') }).checked).toBe(true)
    expect((box as HTMLInputElement).value).toBe('typed-but-unsaved')
  })
})

describe('folders', () => {
  it('saves the folder the picker returns, and nothing when it is cancelled', async () => {
    await open()
    const change = screen.getAllByRole('button', { name: tr('settings', 'folders.changeLabel', { kind: tr('settings', 'folders.movies') }) })[0]!
    main.pickedFolder = null
    fireEvent.click(change)
    await waitFor(() => expect(main.callsTo('settings.pickFolder')).toHaveLength(1))
    expect(main.callsTo('settings.update')).toHaveLength(0)
    main.pickedFolder = '/picked'
    fireEvent.click(change)
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { folders: { movies: '/picked' } } }))
  })

  it('passes a Windows path from the picker through untouched', async () => {
    await open()
    const change = screen.getAllByRole('button', { name: tr('settings', 'folders.changeLabel', { kind: tr('settings', 'folders.music') }) })[0]!
    main.pickedFolder = 'D:\\Media\\Music'
    fireEvent.click(change)
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { folders: { music: 'D:\\Media\\Music' } } }))
  })
})

describe('seeding', () => {
  beforeEach(() => {
    main.settings = { ...main.settings, downloadMethod: 'torrent' }
  })

  it('is not offered with a debrid service', async () => {
    main.settings = { ...main.settings, downloadMethod: 'debrid' }
    await open('download')
    expect(document.querySelector('input[name="seeding"]')).toBeNull()
  })

  it('turns off at once when there is no private site', async () => {
    await open('download')
    fireEvent.click(radio('seeding', 'off'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { seeding: { mode: 'off' } } }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('asks first when a private site is set up, and keeps sharing when declined', async () => {
    main.accounts = [{ id: 1, definitionId: 'c411', name: 'C411', enabled: true, private: true }]
    await open('download')
    await screen.findByText('C411') // the account list arrives after the first render
    fireEvent.click(radio('seeding', 'off'))
    expect(screen.queryByRole('dialog')).not.toBeNull()
    expect(main.callsTo('settings.update')).toHaveLength(0)
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'seeding.keep') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(main.callsTo('settings.update')).toHaveLength(0)
    expect(radio('seeding', 'default').checked).toBe(true)
  })

  it('turns off after the user confirms', async () => {
    main.accounts = [{ id: 1, definitionId: 'c411', name: 'C411', enabled: true, private: true }]
    await open('download')
    await screen.findByText('C411')
    fireEvent.click(radio('seeding', 'off'))
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'seeding.turnOff') }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { seeding: { mode: 'off' } } }))
  })
})

describe('music quality', () => {
  it('choosing Use defaults turns lossless off and drops FLAC from the stored ranking', async () => {
    main.settings = {
      ...main.settings,
      quality: { ...main.settings.quality, music: { mode: 'custom', allowLossless: true, first: 'torrent', rank: ['youtubeMusic', 'mp3_320', 'flac'] } }
    }
    await open('quality')
    fireEvent.click(radio('music-mode', 'default'))
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { quality: { music: { mode: 'default', allowLossless: false, rank: ['youtubeMusic', 'mp3_320'] } } } })
    )
  })

  it('drops FLAC from the ranking when lossless is turned off, and adds it back when on', async () => {
    main.settings = {
      ...main.settings,
      quality: { ...main.settings.quality, music: { mode: 'custom', allowLossless: true, first: 'torrent', rank: ['youtubeMusic', 'mp3_320', 'flac'] } }
    }
    await open('quality')
    const lossless = screen.getByRole('checkbox', { name: new RegExp(tr('settings', 'quality.musicLossless').replace(/[()]/g, '\\$&')) })
    fireEvent.click(lossless)
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { quality: { music: { allowLossless: false, rank: ['youtubeMusic', 'mp3_320'] } } } })
    )
    fireEvent.click(lossless)
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { quality: { music: { allowLossless: true, rank: ['youtubeMusic', 'mp3_320', 'flac'] } } } })
    )
  })

  it('hides the details until Customize is picked', async () => {
    await open('quality')
    expect(radio('video-codec', 'default')).toBeNull()
    fireEvent.click(radio('video-mode', 'custom'))
    await screen.findByRole('radiogroup', { name: tr('settings', 'quality.codec') })
  })

  it('offers the four video format profiles, Default selected, and saves the one picked', async () => {
    await open('quality')
    fireEvent.click(radio('video-mode', 'custom'))
    await screen.findByRole('radiogroup', { name: tr('settings', 'quality.codec') })
    for (const profile of ['compatibility', 'storage', 'default', 'preferStorage'])
      expect(screen.getByText(tr('settings', `quality.codecs.${profile}.name`))).toBeTruthy()
    expect(radio('video-codec', 'default').checked).toBe(true)
    fireEvent.click(radio('video-codec', 'preferStorage'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { quality: { video: { codecProfile: 'preferStorage' } } } }))
    expect(radio('video-codec', 'preferStorage').checked).toBe(true)
  })
})

describe('keys', () => {
  it('never shows a stored key, only that one is saved', async () => {
    main.secrets.tmdbKey = true
    await open('extras')
    const box = (await screen.findByLabelText(tr('settings', 'extras.tmdbKey.label'))) as HTMLInputElement
    await waitFor(() => expect(box.placeholder).toBe(tr('settings', 'extras.keySaved')))
    expect(box.value).toBe('')
    expect(main.callsTo('settings.secretsSet').length).toBeGreaterThan(0)
  })

  it('saves a typed key, clears the box, and can remove it', async () => {
    await open('extras')
    const box = (await screen.findByLabelText(tr('settings', 'extras.tmdbKey.label'))) as HTMLInputElement
    fireEvent.change(box, { target: { value: '  abc123  ' } })
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'extras.saveLabel', { name: tr('settings', 'extras.tmdbKey.label') }) }))
    await waitFor(() => expect(main.callsTo('settings.setSecret')).toEqual([{ name: 'tmdbKey', value: 'abc123' }]))
    await waitFor(() => expect(box.value).toBe(''))
    fireEvent.click(await screen.findByRole('button', { name: tr('settings', 'extras.removeLabel', { name: tr('settings', 'extras.tmdbKey.label') }) }))
    await waitFor(() => expect(main.callsTo('settings.setSecret').at(-1)).toEqual({ name: 'tmdbKey', value: null }))
  })

  it('refuses an absurdly long key and does not send it', async () => {
    await open('extras')
    const box = (await screen.findByLabelText(tr('settings', 'extras.tmdbKey.label'))) as HTMLInputElement
    fireEvent.change(box, { target: { value: 'x'.repeat(513) } })
    expect(screen.getByRole('button', { name: tr('settings', 'extras.saveLabel', { name: tr('settings', 'extras.tmdbKey.label') }) }))
      .toHaveProperty('disabled', true)
    fireEvent.submit(box.closest('form')!)
    expect(main.callsTo('settings.setSecret')).toHaveLength(0)
  })
})

describe('how-to windows', () => {
  it('marks the own keys optional and explains how to get one, with its account and key pages', async () => {
    await open('extras')
    await screen.findByLabelText(tr('settings', 'extras.tmdbKey.label'))
    expect(screen.getAllByText(tr('settings', 'optional'))).toHaveLength(3)
    fireEvent.click(screen.getAllByRole('button', { name: tr('settings', 'howto.button') })[0]!)
    const box = screen.getByRole('dialog', { name: tr('settings', 'howto.tmdbKey.title') })
    expect(box.textContent).toContain(tr('settings', 'howto.tmdbKey.s1'))
    expect(box.textContent).toContain(tr('settings', 'howto.tmdbKey.s4'))
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'howto.tmdbKey.links.key') }))
    await waitFor(() => expect(main.callsTo('app.openExternal')).toEqual([{ url: 'https://www.themoviedb.org/settings/api' }]))
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'howto.ok') }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  /** Ticks C411 in the French list, which opens its account form. */
  async function tickFrench() {
    await open('sites')
    fireEvent.click(await screen.findByRole('button', { name: /^French/ }))
    const list = await screen.findByRole('list', { name: tr('settings', 'sites.trackersLabel', { language: 'French' }) })
    fireEvent.click(within(list).getByRole('checkbox', { name: 'C411' }))
    fireEvent.click(within(list).getByRole('button', { name: tr('settings', 'howto.button') }))
  }

  it('gives a site the feed names its own window', async () => {
    await tickFrench()
    expect(screen.getByRole('dialog', { name: tr('settings', 'howto.c411.title') }).textContent).toContain(tr('settings', 'howto.c411.s2'))
  })

  it('falls back to the general window when the feed names an unknown one', async () => {
    main.recommended = { ...main.recommended, languages: [{ language: 'fr', trackers: [{ ...main.recommended.languages[0]!.trackers[0]!, help: 'gone' }] }] }
    await tickFrench()
    const box = screen.getByRole('dialog', { name: tr('settings', 'howto.site.title', { name: 'C411' }) })
    expect(box.textContent).toContain(tr('settings', 'howto.site.s2'))
  })

  it('explains what the extra sites are for', async () => {
    await open('sites')
    fireEvent.click(await screen.findByRole('button', { name: tr('settings', 'sites.what.button') }))
    const box = screen.getByRole('dialog', { name: tr('settings', 'sites.what.title') })
    expect(box.textContent).toContain(tr('settings', 'sites.what.intro'))
  })
})

describe('debrid key', () => {
  beforeEach(() => {
    main.settings = { ...main.settings, downloadMethod: 'debrid' }
  })

  it('checks the typed key for the chosen service and shows who we are connected as', async () => {
    await open('download')
    fireEvent.change(document.getElementById('debrid-key')!, { target: { value: 'good' } })
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.check') }))
    await screen.findByRole('status')
    expect(main.callsTo('debrid.checkKey')).toEqual([{ service: 'alldebrid', apiKey: 'good' }])
    expect(screen.getByRole('img', { name: tr('settings', 'download.keyChecked') })).toBeTruthy()
  })

  it('says the key did not work, and editing a checked key takes the tick away', async () => {
    await open('download')
    const box = document.getElementById('debrid-key')!
    fireEvent.change(box, { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.check') }))
    await screen.findByText(tr('settings', 'download.fail.badKey', { service: 'AllDebrid' }))
    fireEvent.change(box, { target: { value: 'good' } })
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.check') }))
    await screen.findByRole('img', { name: tr('settings', 'download.keyChecked') })
    fireEvent.change(box, { target: { value: 'good2' } })
    expect(screen.queryByRole('img', { name: tr('settings', 'download.keyChecked') })).toBeNull()
  })

  it('does not carry a checked key over to the other service', async () => {
    await open('download')
    fireEvent.change(document.getElementById('debrid-key')!, { target: { value: 'good' } })
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.check') }))
    await screen.findByRole('img', { name: tr('settings', 'download.keyChecked') })
    fireEvent.click(radio('debrid-service', 'realdebrid'))
    expect(screen.queryByRole('img', { name: tr('settings', 'download.keyChecked') })).toBeNull()
  })
})

describe('sites', () => {
  const siteBox = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
  const list = () => screen.findByRole('list', { name: tr('settings', 'sites.listLabel') })

  it('lists the whole catalogue, the recommended sites ticked', async () => {
    await open('sites')
    await list()
    await screen.findByRole('checkbox', { name: 'Alpha Movies' })
    expect(document.querySelectorAll('li.site').length).toBe(main.catalog.length)
    expect(siteBox('Knaben').checked).toBe(true)
    expect(siteBox('Alpha Movies').checked).toBe(false)
  })

  it('searches and filters the list', async () => {
    const names = () => [...document.querySelectorAll('li.site b')].map((b) => b.textContent)
    const access = () => screen.getByRole('combobox', { name: tr('settings', 'sites.filterAccess') })
    await open('sites')
    await screen.findByRole('checkbox', { name: 'Alpha Movies' })
    const search = screen.getByRole('searchbox', { name: tr('settings', 'sites.searchLabel') })
    fireEvent.change(search, { target: { value: 'knab' } })
    expect(names()).toEqual(['Knaben'])
    fireEvent.change(search, { target: { value: '' } })
    fireEvent.change(access(), { target: { value: 'account' } })
    expect(names()).toEqual(['C411', 'Vault'])
    fireEvent.change(access(), { target: { value: 'all' } })
    fireEvent.change(screen.getByRole('combobox', { name: tr('settings', 'sites.filterMedia') }), { target: { value: 'music' } })
    expect(names()).toEqual(['1337x', 'Knaben', 'Nyaa.si', 'Tunes Hub', 'Vault'])
  })

  it('Cancel on an account site unticks it and closes its details', async () => {
    await open('sites')
    fireEvent.click(await screen.findByRole('checkbox', { name: 'Vault' }))
    await screen.findByLabelText('API key')
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'cancel') }))
    expect(siteBox('Vault').checked).toBe(false)
    expect(screen.queryByLabelText('API key')).toBeNull()
    expect(main.accounts).toEqual([])
  })

  it('adds an open site on a tick and removes it on an untick', async () => {
    await open('sites')
    await screen.findByRole('checkbox', { name: 'Alpha Movies' })
    fireEvent.click(siteBox('Alpha Movies'))
    await waitFor(() => expect(siteBox('Alpha Movies').checked).toBe(true))
    expect(main.accounts.map((a) => a.definitionId)).toEqual(['alpha'])
    fireEvent.click(siteBox('Alpha Movies'))
    await waitFor(() => expect(siteBox('Alpha Movies').checked).toBe(false))
    expect(main.accounts).toEqual([])
  })

  it('adds an account site only after its details pass the check', async () => {
    await open('sites')
    await screen.findByRole('checkbox', { name: 'Vault' })
    main.refusing.add('vault')
    fireEvent.click(siteBox('Vault'))
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'nope' } })
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'sites.checkSave') }))
    await screen.findByText(tr('settings', 'sites.checkRefused', { name: 'Vault' }))
    expect(main.accounts).toEqual([])
    main.refusing.delete('vault')
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'sites.checkSave') }))
    await waitFor(() => expect(screen.queryByLabelText('API key')).toBeNull())
    expect(siteBox('Vault').checked).toBe(true)
    expect(main.accounts.map((a) => a.definitionId)).toEqual(['vault'])
  })

  it('unticking a recommended site turns the recommended set into your own list', async () => {
    await open('sites')
    await screen.findByRole('checkbox', { name: 'Knaben' })
    fireEvent.click(siteBox('1337x'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { sites: { useRecommended: false } } }))
    await waitFor(() => expect(siteBox('1337x').checked).toBe(false))
    expect(siteBox('Knaben').checked).toBe(true)
    // Nyaa came with the set too, so it stays.
    expect(main.accounts.map((a) => a.definitionId)).toEqual(['knaben', 'nyaasi'])
  })
})

describe('sites in your language', () => {
  const sitesText = (key: string, options?: Record<string, unknown>) => tr('settings', `sites.${key}`, options)
  const frenchButton = () => screen.getByRole('button', { name: /^French/ })
  const frenchList = () => screen.getByRole('list', { name: sitesText('trackersLabel', { language: 'French' }) })
  const c411Box = () => within(frenchList()).getByRole('checkbox', { name: 'C411' }) as HTMLInputElement
  const field = (name: string) => document.getElementById(`tracker-${FRENCH_TRACKER.id}-${name}`) as HTMLInputElement | null

  async function openFrench() {
    await open('sites')
    fireEvent.click(await screen.findByRole('button', { name: /^French/ }))
    await screen.findByRole('list', { name: sitesText('trackersLabel', { language: 'French' }) })
  }

  it('has its own heading, and a labelled language button that lists nothing before the click', async () => {
    await open('sites')
    await screen.findByText(sitesText('languagesTitle'))
    const button = await screen.findByRole('button', { name: /^French/ })
    expect(button.textContent).toContain(sitesText('showTrackers'))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('list', { name: sitesText('trackersLabel', { language: 'French' }) })).toBeNull()
  })

  it('lists C411 unticked under "French"; a tick shows its boxes and the check', async () => {
    await openFrench()
    expect(screen.getByRole('heading', { level: 3, name: 'French' })).toBeTruthy()
    expect(c411Box().checked).toBe(false)
    expect(field('username')).toBeNull()
    fireEvent.click(c411Box())
    expect(c411Box().checked).toBe(true)
    expect(field('username')).not.toBeNull()
    expect(field('password')).not.toBeNull()
    expect(within(frenchList()).getByRole('button', { name: sitesText('checkSave') })).toBeTruthy()
  })

  it('shows a site already added as ticked, and an untick removes it', async () => {
    main.accounts = [{ id: 1, definitionId: 'c411', name: 'C411', enabled: true, private: true }]
    await openFrench()
    await waitFor(() => expect(c411Box().checked).toBe(true))
    fireEvent.click(c411Box())
    await waitFor(() => expect(c411Box().checked).toBe(false))
    expect(main.accounts).toEqual([])
  })

  it('hiding the list with a site ticked but not checked says it is not added yet, and can leave it out', async () => {
    await openFrench()
    fireEvent.click(c411Box())
    fireEvent.change(field('username')!, { target: { value: 'ada' } })
    fireEvent.click(frenchButton())
    await screen.findByText(sitesText('trackerPending', { names: 'C411' }))
    expect(frenchButton().getAttribute('aria-expanded')).toBe('true')
    expect(field('username')!.value).toBe('ada')
    fireEvent.click(screen.getByRole('button', { name: sitesText('trackerLeaveOut') }))
    await waitFor(() => expect(frenchButton().getAttribute('aria-expanded')).toBe('false'))
    expect(screen.queryByText(sitesText('trackerPending', { names: 'C411' }))).toBeNull()
    expect(main.callsTo('indexers.saveAccount')).toHaveLength(0)
  })

  it('keeps the details open to try again when the check fails, and Cancel closes them', async () => {
    await openFrench()
    main.refusing.add('c411')
    fireEvent.click(c411Box())
    fireEvent.change(field('username')!, { target: { value: 'ada' } })
    fireEvent.change(field('password')!, { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await screen.findByText(sitesText('checkRefused', { name: 'C411' }))
    expect(field('username')!.value).toBe('ada')
    expect(main.accounts).toEqual([])
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'cancel') }))
    expect(c411Box().checked).toBe(false)
    expect(field('username')).toBeNull()
  })

  it('asks for every box before checking', async () => {
    await openFrench()
    fireEvent.click(c411Box())
    fireEvent.change(field('username')!, { target: { value: 'ada' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await screen.findByText(sitesText('fillAll', { name: 'C411' }))
    expect(main.callsTo('indexers.saveAccount')).toHaveLength(0)
  })

  it("describes the site in our own plain words, not the catalogue's", async () => {
    await openFrench()
    expect(within(frenchList()).getByText(sitesText('trackerAbout.c411'))).toBeTruthy()
    expect(within(frenchList()).queryByText('C411 is a site')).toBeNull()
  })

  it('hiding the list with nothing ticked just hides it', async () => {
    await openFrench()
    fireEvent.click(frenchButton())
    await waitFor(() => expect(frenchButton().getAttribute('aria-expanded')).toBe('false'))
    expect(screen.queryByText(sitesText('trackerPending', { names: 'C411' }))).toBeNull()
  })
})

describe('sites for what you watch', () => {
  const sitesText = (key: string, options?: Record<string, unknown>) => tr('settings', `sites.${key}`, options)
  const frenchButton = () => screen.getByRole('button', { name: /^French/ })
  const animeButton = () => screen.getByRole('button', { name: new RegExp(`^${sitesText('contents.anime')}`) })
  const nyaaBox = () => screen.getByRole('checkbox', { name: 'Nyaa' }) as HTMLInputElement

  it('opens one card at a time across both sections', async () => {
    await open('sites')
    fireEvent.click(await screen.findByRole('button', { name: /^French/ }))
    fireEvent.click(animeButton())
    expect(animeButton().getAttribute('aria-expanded')).toBe('true')
    expect(frenchButton().getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText(sitesText('contentAsked.anime'))).toBeTruthy()
    fireEvent.click(frenchButton())
    expect(animeButton().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('checkbox', { name: 'Nyaa' })).toBeNull()
  })

  it('Nyaa comes with the recommended sites, and unticking it keeps the others as your own list', async () => {
    await open('sites')
    await screen.findByRole('checkbox', { name: 'Knaben' })
    expect(animeButton().textContent).toContain(sitesText('addedShow', { count: 1 }))
    fireEvent.click(animeButton())
    expect(nyaaBox().checked).toBe(true)
    await waitFor(() => expect(nyaaBox().disabled).toBe(false))
    fireEvent.click(nyaaBox())
    await waitFor(() => expect(nyaaBox().checked).toBe(false))
    expect(lastUpdate()).toEqual({ patch: { sites: { useRecommended: false } } })
    expect(main.accounts.map((a) => a.definitionId).sort()).toEqual(['1337x', 'knaben'])
  })
})

describe('languages tab', () => {
  const L = (key: string, language?: string) => tr('settings', `languages.${key}`, language ? { language } : undefined)
  const spokenRows = () => screen.getByRole('list', { name: L('spoken.title') })
  const subtitleRows = () => screen.queryByRole('list', { name: L('subtitles.title') })
  const playsFirst = (name: string) => screen.getByRole('radio', { name: L('playsFirstLabel', name) }) as HTMLInputElement
  const need = (name: string) => screen.getByRole('group', { name: L('needLabel', name) })
  /** The saved request always holds together: one spoken language at least, none twice, plays-first among them. */
  const stillValid = () => expect(languageRequestProblem(main.settings.languages)).toBeNull()
  const withSpoken = (audio: SpokenLanguage[], first: AudioPreference) => {
    main.settings = { ...main.settings, languages: { ...main.settings.languages, audio, playsFirst: first } }
  }

  it('starts on the original language, a must that plays first and cannot be removed, and English subtitles', async () => {
    await open('languages')
    expect(within(spokenRows()).getAllByRole('listitem')).toHaveLength(1)
    expect(within(spokenRows()).getByText(L('original'))).toBeTruthy()
    expect(playsFirst(L('original')).checked).toBe(true)
    expect(within(need(L('original'))).getByRole('button', { name: L('must') }).getAttribute('aria-pressed')).toBe('true')
    expect(within(spokenRows()).queryByRole('button', { name: L('remove', L('original')) })).toBeNull()
    expect(within(subtitleRows()!).getByText('English')).toBeTruthy()
  })

  it('adding a spoken language lists the others in the usual order and adds the pick as nice to have', async () => {
    await open('languages')
    fireEvent.click(screen.getByRole('button', { name: `+ ${L('addSpoken')}` }))
    const choices = within(screen.getByRole('list', { name: `${L('addSpoken')}` })).getAllByRole('button').map((b) => b.textContent)
    expect(choices).toEqual(['English', 'Français', 'Deutsch', 'Nederlands', 'Español', 'Italiano'])
    fireEvent.click(screen.getByRole('button', { name: 'Français' }))
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { languages: { audio: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }] } } })
    )
    expect(within(need('Français')).getByRole('button', { name: L('nice') }).getAttribute('aria-pressed')).toBe('true')
    expect(screen.getByRole('button', { name: L('remove', L('original')) })).toBeTruthy()
    stillValid()
  })

  it('switches a language between must have and nice to have', async () => {
    withSpoken([{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], 'original')
    await open('languages')
    fireEvent.click(within(need('Français')).getByRole('button', { name: L('must') }))
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { languages: { audio: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'must' }] } } })
    )
    fireEvent.click(within(need(L('original'))).getByRole('button', { name: L('nice') }))
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { languages: { audio: [{ lang: 'original', need: 'nice' }, { lang: 'fr', need: 'must' }] } } })
    )
    stillValid()
  })

  it('exactly one language plays first, and moving it saves just that', async () => {
    withSpoken([{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], 'original')
    await open('languages')
    fireEvent.click(playsFirst('Français'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { playsFirst: 'fr' } } }))
    expect(playsFirst('Français').checked).toBe(true)
    expect(playsFirst(L('original')).checked).toBe(false)
    stillValid()
  })

  it('removing the language that plays first hands it to the first one left, and the last row cannot be removed', async () => {
    withSpoken([{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], 'fr')
    await open('languages')
    fireEvent.click(screen.getByRole('button', { name: L('remove', 'Français') }))
    await waitFor(() =>
      expect(lastUpdate()).toEqual({ patch: { languages: { audio: [{ lang: 'original', need: 'must' }], playsFirst: 'original' } } })
    )
    expect(playsFirst(L('original')).checked).toBe(true)
    expect(screen.queryByRole('button', { name: L('remove', L('original')) })).toBeNull()
    stillValid()
  })

  it('removing another row keeps the language that plays first', async () => {
    withSpoken([{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], 'fr')
    await open('languages')
    fireEvent.click(screen.getByRole('button', { name: L('remove', L('original')) }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { audio: [{ lang: 'fr', need: 'nice' }] } } }))
    stillValid()
  })

  it('subtitles are a plain list: add and remove, never a must have', async () => {
    await open('languages')
    expect(screen.getByText(L('subtitles.help'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: `+ ${L('addSubtitles')}` }))
    const choices = within(screen.getByRole('list', { name: L('addSubtitles') })).getAllByRole('button').map((b) => b.textContent)
    expect(choices).toEqual(['Français', 'Deutsch', 'Nederlands', 'Español', 'Italiano'])
    fireEvent.click(screen.getByRole('button', { name: 'Deutsch' }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { subtitles: ['en', 'de'] } } }))
    expect(within(subtitleRows()!).queryByRole('group')).toBeNull()
    fireEvent.click(within(subtitleRows()!).getByRole('button', { name: L('remove', 'English') }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { subtitles: ['de'] } } }))
    fireEvent.click(within(subtitleRows()!).getByRole('button', { name: L('remove', 'Deutsch') }))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { subtitles: [] } } }))
    expect(screen.getByText(L('subtitles.none'))).toBeTruthy()
  })

  it('asks before every Auto search by default, and can be turned off', async () => {
    await open('languages')
    const ask = screen.getByRole('switch', { name: L('ask.label') }) as HTMLInputElement
    expect(ask.checked).toBe(true)
    fireEvent.click(ask)
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { askBeforeAuto: false } } }))
  })

  it('asks what to keep by default when a download has other languages, or leaves files alone', async () => {
    await open('languages')
    expect(radio('extra-languages', 'ask').checked).toBe(true)
    fireEvent.click(radio('extra-languages', 'never'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { languages: { extraLanguages: 'never' } } }))
  })

  it('the Quality tab no longer holds any language choice', async () => {
    await open('quality')
    const quality = document.getElementById('settings-panel-quality')!
    expect(within(quality).queryByRole('list', { name: L('spoken.title') })).toBeNull()
    expect(quality.querySelector('input[name="extra-languages"]')).toBeNull()
  })
})

describe('copies that do not say their video format', () => {
  it('starts on "Ask me each time"', async () => {
    await open('quality')
    expect(radio('unsure-choice', 'ask').checked).toBe(true)
  })

  it('choosing a side saves just that, and "Ask me each time" turns the question back on', async () => {
    await open('quality')
    fireEvent.click(radio('unsure-choice', 'best'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { quality: { unsure: 'best' } } }))
    fireEvent.click(radio('unsure-choice', 'ask'))
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { quality: { unsure: 'ask' } } }))
    expect(main.settings.quality.unsure).toBe('ask')
  })
})

describe('the direct torrent privacy settings', () => {
  const warningSwitch = () => screen.getByRole('switch', { name: tr('settings', 'download.torrent.vpnWarning') })

  it('are only offered with direct torrent', async () => {
    main.settings = { ...main.settings, downloadMethod: 'debrid' }
    await open('download')
    expect(screen.queryByRole('switch', { name: tr('settings', 'download.torrent.vpnWarning') })).toBeNull()
  })

  it('turns the VPN warning back on after "Never show this" switched it off', async () => {
    main.settings = { ...main.settings, downloadMethod: 'torrent', torrent: { vpnWarning: false } }
    await open('download')
    expect((warningSwitch() as HTMLInputElement).checked).toBe(false)
    fireEvent.click(warningSwitch())
    await waitFor(() => expect(lastUpdate()).toEqual({ patch: { torrent: { vpnWarning: true } } }))
  })

  it('offer only the warning: no VPN to pick, no address to type, nothing to check', async () => {
    main.settings = { ...main.settings, downloadMethod: 'torrent' }
    await open('download')
    expect(warningSwitch()).toBeTruthy()
    expect(screen.getAllByRole('switch')).toHaveLength(1)
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(document.querySelector('input[name="vpn-provider"]')).toBeNull()
    expect(screen.getByText(tr('settings', 'download.torrent.vpn'))).toBeTruthy()
  })
})

describe('search history', () => {
  it('clears the past searches of every tab in one click and says so', async () => {
    await open()
    expect(screen.queryByText(tr('settings', 'history.cleared'))).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'history.clear') }))
    await screen.findByText(tr('settings', 'history.cleared'))
    expect(main.callsTo('searchHistory.clear')).toEqual([{}])
  })

  it('says so plainly when clearing fails', async () => {
    await open()
    main.failing.set('searchHistory.clear', 'UNKNOWN')
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'history.clear') }))
    await screen.findByText(tr('common', 'errors.generic'))
    expect(screen.queryByText(tr('settings', 'history.cleared'))).toBeNull()
  })
})

describe('tabs', () => {
  /** The headings of the blocks a person can see right now. */
  const shownBlocks = () =>
    [...document.querySelectorAll<HTMLElement>('section.grp > h2')].filter((h) => !h.closest('[hidden]')).map((h) => h.textContent)
  const title = (key: string) => tr('settings', `${key}.title`)
  const extrasBlocks = [title('extras'), `${title('zlibrary')}${tr('settings', 'optional')}`]

  it('each tab shows its own blocks, and together they hold every block', async () => {
    main.settings = { ...main.settings, downloadMethod: 'torrent' }
    await open()
    const expected: Record<SettingsTab, string[]> = {
      general: [title('titles'), title('folders'), title('start'), title('messages'), title('history')],
      languages: [title('languages.spoken'), title('languages.subtitles'), title('languages.ask'), title('languages.extra'), title('language')],
      download: [title('download'), title('seeding')],
      sites: [title('sites')],
      quality: [title('quality')],
      extras: extrasBlocks,
      updates: [title('updates')]
    }
    for (const tab of SETTINGS_TABS) {
      fireEvent.click(tabButton(tab))
      expect(tabButton(tab).getAttribute('aria-selected')).toBe('true')
      expect(shownBlocks()).toEqual(expected[tab])
    }
    const all = [...document.querySelectorAll('section.grp > h2')].map((h) => h.textContent)
    expect(all.sort()).toEqual(Object.values(expected).flat().sort())
  })

  it('opens on General, and moves with the arrow keys, Home and End', async () => {
    await open()
    expect(tabButton('general').getAttribute('aria-selected')).toBe('true')
    expect(SETTINGS_TABS.map((tab) => tabButton(tab).tabIndex)).toEqual([0, -1, -1, -1, -1, -1, -1])
    tabButton('general').focus()
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabButton('languages'))
    expect(tabButton('languages').getAttribute('aria-selected')).toBe('true')
    expect(screen.getByRole('tabpanel').getAttribute('aria-labelledby')).toBe(tabButton('languages').id)
    fireEvent.keyDown(document.activeElement!, { key: 'End' })
    expect(document.activeElement).toBe(tabButton('updates'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowRight' })
    expect(document.activeElement).toBe(tabButton('general'))
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowLeft' })
    expect(document.activeElement).toBe(tabButton('updates'))
    fireEvent.keyDown(document.activeElement!, { key: 'Home' })
    expect(document.activeElement).toBe(tabButton('general'))
    expect(shownBlocks()[0]).toBe(title('titles'))
  })

  it('comes back on the tab last opened', async () => {
    const first = renderEn(<SettingsScreen />)
    await screen.findByRole('heading', { level: 1 })
    fireEvent.click(tabButton('extras'))
    first.unmount()
    await open()
    expect(tabButton('extras').getAttribute('aria-selected')).toBe('true')
    expect(shownBlocks()).toEqual(extrasBlocks)
  })

  it('keeps a half-typed key when the person looks at another tab', async () => {
    await open('extras')
    const box = (await screen.findByLabelText(tr('settings', 'extras.tmdbKey.label'))) as HTMLInputElement
    fireEvent.change(box, { target: { value: 'half' } })
    fireEvent.click(tabButton('general'))
    fireEvent.click(tabButton('extras'))
    expect((screen.getByLabelText(tr('settings', 'extras.tmdbKey.label')) as HTMLInputElement).value).toBe('half')
  })
})
