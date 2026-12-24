import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/types'
import { FakeMain, FRENCH_TRACKER, tr } from '../settings/testkit'
import { SetupWizard, STEPS, wizardPatch } from './SetupWizard'

let main: FakeMain
let onDone: (settings: Settings) => void

beforeEach(() => {
  main = new FakeMain()
  onDone = vi.fn()
})

const radio = (name: string, value: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!
const title = () => screen.getByRole('heading', { level: 2 }).textContent
const nextButton = () => screen.getByRole('button', { name: tr('setup', 'next') })
const backButton = () => screen.getByRole('button', { name: tr('setup', 'back') })
const next = () => fireEvent.click(nextButton())
const back = () => fireEvent.click(backButton())
const stepTitle = (id: string) => tr('setup', `steps.${id}.title`)

function start(over: Partial<Settings> = {}) {
  render(<SetupWizard initial={{ ...main.settings, ...over }} onDone={onDone} />)
}

/** Walk forward to the given step, clicking Next on every page before it. */
async function goTo(id: (typeof STEPS)[number]) {
  const here = STEPS.findIndex((s) => stepTitle(s) === title())
  for (const step of STEPS.slice(here)) {
    if (step === id) return
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    expect(title()).toBe(stepTitle(step))
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle(STEPS[STEPS.indexOf(step) + 1]!) })
  }
}

async function checkDebridKey(key: string) {
  fireEvent.change(document.getElementById('debrid-key')!, { target: { value: key } })
  fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.check') }))
}

describe('order and navigation', () => {
  it('asks the SPEC pages in order, each with Back and Next, and ends on Done', async () => {
    start({ downloadMethod: 'torrent' })
    const seen: Array<string | null> = []
    for (const step of STEPS) {
      seen.push(title())
      expect(title()).toBe(stepTitle(step))
      if (step === STEPS.at(-1)) break
      next()
      await screen.findByRole('heading', { level: 2, name: stepTitle(STEPS[STEPS.indexOf(step) + 1]!) })
    }
    expect(seen).toHaveLength(STEPS.length)
    expect(screen.queryByRole('button', { name: tr('setup', 'next') })).toBeNull()
    expect(screen.getByRole('button', { name: tr('setup', 'done') })).toBeTruthy()
    expect(STEPS.slice(0, 3)).toEqual(['language', 'folders', 'method'])
  })

  it('cannot go back from the first page', () => {
    start()
    expect(backButton()).toHaveProperty('disabled', true)
  })

  it('keeps what was chosen when going back and forward', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('resolution')
    fireEvent.click(radio('res-tv', '720p'))
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle('audio') })
    back()
    await screen.findByRole('heading', { level: 2, name: stepTitle('resolution') })
    expect(radio('res-tv', '720p').checked).toBe(true)
    expect(radio('res-movies', '1080p').checked).toBe(true)
  })

  it('asks the spoken languages right after the video resolution, with the original language already there and playing first', async () => {
    expect(STEPS.indexOf('audio')).toBe(STEPS.indexOf('resolution') + 1)
    start({ downloadMethod: 'torrent' })
    await goTo('audio')
    const rows = screen.getByRole('list', { name: tr('settings', 'languages.spoken.title') })
    expect(within(rows).getAllByRole('listitem')).toHaveLength(1)
    expect(within(rows).getByText(tr('settings', 'languages.original'))).toBeTruthy()
    const first = screen.getByRole('radio', { name: tr('settings', 'languages.playsFirstLabel', { language: tr('settings', 'languages.original') }) })
    expect((first as HTMLInputElement).checked).toBe(true)
  })

  it('spoken languages chosen in the table reach the saved patch', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('audio')
    fireEvent.click(screen.getByRole('button', { name: `+ ${tr('settings', 'languages.addSpoken')}` }))
    fireEvent.click(screen.getByRole('button', { name: 'Français' }))
    fireEvent.click(screen.getByRole('radio', { name: tr('settings', 'languages.playsFirstLabel', { language: 'Français' }) }))
    const need = screen.getByRole('group', { name: tr('settings', 'languages.needLabel', { language: 'Français' }) })
    fireEvent.click(within(need).getByRole('button', { name: tr('settings', 'languages.must') }))
    await goTo('start')
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'done') }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('setup.complete')[0]).toMatchObject({
      patch: {
        languages: {
          audio: [
            { lang: 'original', need: 'must' },
            { lang: 'fr', need: 'must' }
          ],
          playsFirst: 'fr'
        }
      }
    })
  })

  it('every page already holds an answer: the default for each choice is selected', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('video')
    expect(radio('video-mode', 'default').checked).toBe(true)
    await goTo('resolution')
  })

  it('Customize shows the four video format profiles and the choice reaches the saved patch', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('video')
    expect(radio('video-codec', 'default')).toBeNull()
    fireEvent.click(radio('video-mode', 'custom'))
    expect(radio('video-codec', 'default').checked).toBe(true)
    for (const profile of ['compatibility', 'storage', 'default', 'preferStorage'])
      expect(screen.getByText(tr('settings', `quality.codecs.${profile}.name`))).toBeTruthy()
    fireEvent.click(radio('video-codec', 'compatibility'))
    expect(radio('video-codec', 'compatibility').checked).toBe(true)
    await goTo('start')
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'done') }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('setup.complete')[0]).toMatchObject({ patch: { quality: { video: { mode: 'custom', codecProfile: 'compatibility', allowLossless: false } } } })
  })

  it('Use defaults saves the Default profile and no lossless video, whatever Customize held', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('video')
    fireEvent.click(radio('video-mode', 'custom'))
    fireEvent.click(radio('video-codec', 'storage'))
    fireEvent.click(radio('video-mode', 'default'))
    await goTo('start')
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'done') }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('setup.complete')[0]).toMatchObject({ patch: { quality: { video: { mode: 'default', codecProfile: 'default', allowLossless: false } } } })
  })
})

describe('language page', () => {
  it('switches the wizard to the chosen language at once', async () => {
    start()
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'language.title') }))
    fireEvent.click(await screen.findByRole('button', { name: /Français/ }))
    await screen.findByRole('button', { name: /Suivant/ })
    expect(document.documentElement.lang).toBe('fr')
  })

  it('reopens the list on the chosen language, selected and focused', async () => {
    start()
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'language.title') }))
    fireEvent.click(await screen.findByRole('button', { name: /Français/ }))
    await screen.findByRole('button', { name: /Suivant/ })
    fireEvent.click(document.querySelector<HTMLElement>('button[aria-haspopup="dialog"]')!)
    const focused = (await screen.findByRole('dialog')).ownerDocument.activeElement as HTMLElement
    expect(focused.textContent).toContain('Français')
    expect(focused.classList.contains('on')).toBe(true)
  })
})

describe('how to download', () => {
  it('blocks Next until the debrid key is checked, and says when it did not work', async () => {
    start({ downloadMethod: 'debrid' })
    await goTo('method')
    expect(nextButton()).toHaveProperty('disabled', true)
    await checkDebridKey('nope')
    await screen.findByText(tr('settings', 'download.fail.badKey', { service: 'AllDebrid' }))
    expect(nextButton()).toHaveProperty('disabled', true)
    await checkDebridKey('good')
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    expect(main.callsTo('debrid.checkKey')).toEqual([
      { service: 'alldebrid', apiKey: 'nope' },
      { service: 'alldebrid', apiKey: 'good' }
    ])
  })

  it('blocks again when the checked key is edited, or the service changes', async () => {
    start({ downloadMethod: 'debrid' })
    await goTo('method')
    await checkDebridKey('good')
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    fireEvent.change(document.getElementById('debrid-key')!, { target: { value: 'good ' } })
    expect(nextButton()).toHaveProperty('disabled', true)
    await checkDebridKey('good')
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    fireEvent.click(radio('debrid-service', 'realdebrid'))
    expect(nextButton()).toHaveProperty('disabled', true)
  })

  it('starts on direct torrents, offers AllDebrid first, and explains in a window why a service or a VPN is needed', async () => {
    start()
    await goTo('method')
    expect(radio('method', 'torrent').checked).toBe(true)
    fireEvent.click(radio('method', 'debrid'))
    expect(radio('debrid-service', 'alldebrid').checked).toBe(true)
    expect(document.querySelector('.chip.rec')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.why.button') }))
    const box = screen.getByRole('dialog', { name: tr('settings', 'download.why.title') })
    expect(box.textContent).toContain(tr('settings', 'download.why.debridTitle'))
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.why.ok') }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('torrent needs no key, shows the VPN warning, and never calls the key check', async () => {
    start()
    await goTo('method')
    expect(screen.getByRole('note').textContent).toContain(tr('settings', 'download.torrent.vpn'))
    expect(nextButton()).toHaveProperty('disabled', false)
    expect(main.callsTo('debrid.checkKey')).toHaveLength(0)
  })

  it('does not ask again for a debrid account that is already connected', async () => {
    start({ downloadMethod: 'debrid', debrid: { service: 'realdebrid', account: { username: 'ada', premiumUntil: null, checkedAt: '2026-10-20T10:00:00Z' } } })
    await goTo('method')
    expect(nextButton()).toHaveProperty('disabled', false)
  })
})

describe('choosing sites', () => {
  const sitesText = (key: string, options?: Record<string, unknown>) => tr('settings', `sites.${key}`, options)
  const siteBox = (name: string) => screen.getByRole('checkbox', { name }) as HTMLInputElement
  const saved = () => main.callsTo('indexers.saveAccount').map((c) => (c as { definitionId: string }).definitionId)

  async function openOwn() {
    start({ downloadMethod: 'torrent' })
    await goTo('sites')
    fireEvent.click(radio('sites-mode', 'own'))
    await screen.findByRole('list', { name: sitesText('listLabel') })
    await screen.findByRole('checkbox', { name: 'Alpha Movies' })
  }

  it('offers the recommended sites and a choice of your own, recommended already picked', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('sites')
    expect(radio('sites-mode', 'recommended').checked).toBe(true)
    expect(radio('sites-mode', 'own').checked).toBe(false)
    expect(screen.getByText(sitesText('recommended'))).toBeTruthy()
    expect(screen.getByText(sitesText('own'))).toBeTruthy()
    expect(screen.queryByRole('list', { name: sitesText('listLabel') })).toBeNull()
  })

  it('Next without choosing keeps the recommended sites and saves no account', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('sites')
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle('trackers') })
    expect(saved()).toEqual([])
    expect(screen.queryByText(tr('setup', 'noSites'))).toBeNull()
  })

  it('lists the whole catalogue, the recommended sites ticked, and an account tag on the private ones', async () => {
    await openOwn()
    expect(siteBox('1337x').checked).toBe(true)
    expect(siteBox('Knaben').checked).toBe(true)
    expect(siteBox('Alpha Movies').checked).toBe(false)
    expect(document.querySelectorAll('.site .chip.rec')).toHaveLength(2)
    expect(document.querySelectorAll('.site .chip.kind')).toHaveLength(2)
  })

  it('searches and filters the list', async () => {
    await openOwn()
    fireEvent.change(screen.getByRole('searchbox', { name: sitesText('searchLabel') }), { target: { value: 'knab' } })
    expect(document.querySelectorAll('li.site')).toHaveLength(1)
    fireEvent.change(screen.getByRole('searchbox', { name: sitesText('searchLabel') }), { target: { value: '' } })
    fireEvent.change(screen.getByRole('combobox', { name: sitesText('filterAccess') }), { target: { value: 'account' } })
    expect([...document.querySelectorAll('li.site b')].map((b) => b.textContent)).toEqual(['C411', 'Vault'])
    fireEvent.change(screen.getByRole('combobox', { name: sitesText('filterAccess') }), { target: { value: 'all' } })
    fireEvent.change(screen.getByRole('combobox', { name: sitesText('filterMedia') }), { target: { value: 'music' } })
    expect([...document.querySelectorAll('li.site b')].map((b) => b.textContent)).toEqual(['1337x', 'Knaben', 'Nyaa.si', 'Tunes Hub', 'Vault'])
  })

  it('saves exactly the chosen mix of an open site and an account site', async () => {
    await openOwn()
    // start from nothing: untick the two recommended ones, tick Alpha (open) and Vault (account)
    fireEvent.click(siteBox('1337x'))
    await waitFor(() => expect(siteBox('1337x').checked).toBe(false))
    fireEvent.click(siteBox('Knaben'))
    await waitFor(() => expect(siteBox('Knaben').checked).toBe(false))
    fireEvent.click(siteBox('Alpha Movies'))
    await waitFor(() => expect(siteBox('Alpha Movies').checked).toBe(true))
    fireEvent.click(siteBox('Vault'))
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: ' key-1 ' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await waitFor(() => expect(siteBox('Vault').checked).toBe(true))

    expect(main.accounts.filter((a) => a.enabled).map((a) => a.definitionId).sort()).toEqual(['alpha', 'vault'])
    expect(main.callsTo('indexers.saveAccount').find((c) => (c as { definitionId: string }).definitionId === 'vault')).toEqual({
      definitionId: 'vault',
      credentials: { apikey: 'key-1' },
      enabled: true
    })
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle('trackers') })
    await goTo('start')
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'done') }))
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('setup.complete')[0]).toMatchObject({ patch: { sites: { useRecommended: false } } })
  })

  it('adds an account site only when its check passes; the box shows ticked while its details are open', async () => {
    await openOwn()
    main.refusing.add('vault')
    fireEvent.click(siteBox('Vault'))
    expect(siteBox('Vault').checked).toBe(true)
    fireEvent.change(await screen.findByLabelText('API key'), { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await screen.findByText(sitesText('checkRefused', { name: 'Vault' }))
    expect(screen.getByLabelText('API key')).toBeTruthy()
    expect(main.accounts).toEqual([])

    main.refusing.delete('vault')
    fireEvent.change(screen.getByLabelText('API key'), { target: { value: 'right' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await waitFor(() => expect(screen.queryByLabelText('API key')).toBeNull())
    expect(siteBox('Vault').checked).toBe(true)
    expect(main.accounts.map((a) => a.definitionId)).toEqual(['vault'])
  })

  it('Cancel on an account site unticks it and closes its details', async () => {
    await openOwn()
    fireEvent.click(siteBox('Vault'))
    await screen.findByLabelText('API key')
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'cancel') }))
    expect(siteBox('Vault').checked).toBe(false)
    expect(screen.queryByLabelText('API key')).toBeNull()
    expect(main.accounts).toEqual([])
  })

  it('asks nothing before an account site is ticked; an open site is added on a tick and removed on an untick', async () => {
    await openOwn()
    expect(screen.queryByLabelText('API key')).toBeNull()
    fireEvent.click(siteBox('Alpha Movies'))
    await waitFor(() => expect(siteBox('Alpha Movies').checked).toBe(true))
    fireEvent.click(siteBox('Alpha Movies'))
    await waitFor(() => expect(siteBox('Alpha Movies').checked).toBe(false))
    expect(main.accounts).toEqual([])
  })

  it('warns that searches will find nothing when no site is left, and lets you go back or go on', async () => {
    await openOwn()
    fireEvent.click(siteBox('1337x'))
    await waitFor(() => expect(siteBox('1337x').checked).toBe(false))
    fireEvent.click(siteBox('Knaben'))
    await waitFor(() => expect(siteBox('Knaben').checked).toBe(false))
    next()
    await screen.findByText(tr('setup', 'noSites'))
    expect(title()).toBe(stepTitle('sites'))

    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'noSitesBack') }))
    expect(screen.queryByText(tr('setup', 'noSites'))).toBeNull()
    expect(title()).toBe(stepTitle('sites'))

    next()
    await screen.findByText(tr('setup', 'noSites'))
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'noSitesGo') }))
    await screen.findByRole('heading', { level: 2, name: stepTitle('trackers') })
  })

  it('going back to the recommended sites drops the ones picked on this page', async () => {
    await openOwn()
    fireEvent.click(siteBox('Alpha Movies'))
    // Ticked once the page knows the site was added, not only main.
    await waitFor(() => expect(siteBox('Alpha Movies').checked).toBe(true))
    expect(main.accounts).toHaveLength(1)
    fireEvent.click(radio('sites-mode', 'recommended'))
    await waitFor(() => expect(main.accounts).toEqual([]))
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle('trackers') })
  })
})

describe('sites in your language', () => {
  const sitesText = (key: string, options?: Record<string, unknown>) => tr('settings', `sites.${key}`, options)
  const frenchButton = () => screen.getByRole('button', { name: /^French/ })
  const c411Box = () => screen.getByRole('checkbox', { name: 'C411' }) as HTMLInputElement
  const field = (name: string) => document.getElementById(`tracker-${FRENCH_TRACKER.id}-${name}`) as HTMLInputElement | null

  async function openTrackers() {
    start({ downloadMethod: 'torrent' })
    await goTo('trackers')
    await waitFor(() => expect(frenchButton()).toBeTruthy())
  }
  async function openFrench() {
    await openTrackers()
    fireEvent.click(frenchButton())
    await screen.findByRole('list', { name: sitesText('trackersLabel', { language: 'French' }) })
    // the catalogue (what the site carries) arrives after the first render
    await waitFor(() => expect(document.querySelector('.langtrackers .smeta')?.textContent).toContain(sitesText('media.movie')))
  }

  it('shows each language as a button with its name and what a click does, and lists nothing before the click', async () => {
    await openTrackers()
    const button = frenchButton()
    expect(button.textContent).toContain('French')
    expect(button.textContent).toContain(sitesText('showTrackers'))
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('checkbox', { name: 'C411' })).toBeNull()
  })

  it('lists the language\'s sites under its name, none ticked and no boxes to fill', async () => {
    await openFrench()
    expect(frenchButton().getAttribute('aria-expanded')).toBe('true')
    expect(frenchButton().textContent).toContain(sitesText('hideTrackers'))
    expect(screen.getByRole('heading', { level: 3, name: 'French' })).toBeTruthy()
    expect(c411Box().checked).toBe(false)
    expect(document.querySelector('.langtrackers .chip.kind')?.textContent).toBe(sitesText('accountTag'))
    expect(field('username')).toBeNull()
    expect(screen.queryByRole('button', { name: sitesText('checkSave') })).toBeNull()
  })

  it('a tick shows the box ticked with exactly that site\'s boxes and the check; a passing check adds it, an untick removes it', async () => {
    await openFrench()
    fireEvent.click(c411Box())
    expect(c411Box().checked).toBe(true)
    expect(field('username')).not.toBeNull()
    expect(field('password')).not.toBeNull()
    expect(document.querySelectorAll('.langtrackers input.field')).toHaveLength(FRENCH_TRACKER.fields.length)
    fireEvent.change(field('username')!, { target: { value: ' ada ' } })
    fireEvent.change(field('password')!, { target: { value: 'secret' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await waitFor(() => expect(field('username')).toBeNull())
    expect(c411Box().checked).toBe(true)
    expect(main.callsTo('indexers.saveAccount')).toEqual([{ definitionId: 'c411', credentials: { username: 'ada', password: 'secret' }, enabled: true }])

    fireEvent.click(c411Box())
    await waitFor(() => expect(c411Box().checked).toBe(false))
    expect(main.accounts).toEqual([])
  })

  it('does not add a site whose check fails, and keeps its details open to try again', async () => {
    await openFrench()
    main.refusing.add('c411')
    fireEvent.click(c411Box())
    fireEvent.change(field('username')!, { target: { value: 'ada' } })
    fireEvent.change(field('password')!, { target: { value: 'wrong' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await screen.findByText(sitesText('checkRefused', { name: 'C411' }))
    expect(field('username')!.value).toBe('ada')
    expect(main.accounts).toEqual([])
  })

  it('Cancel unticks the site and closes its boxes', async () => {
    await openFrench()
    fireEvent.click(c411Box())
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'cancel') }))
    expect(c411Box().checked).toBe(false)
    expect(field('username')).toBeNull()
  })

  it('describes the site in our own plain words, not the catalogue\'s', async () => {
    await openFrench()
    expect(screen.getByText(sitesText('trackerAbout.c411'))).toBeTruthy()
    expect(screen.queryByText('C411 is a site')).toBeNull()
  })

  it('asks for every box before checking', async () => {
    await openFrench()
    fireEvent.click(c411Box())
    fireEvent.change(field('username')!, { target: { value: 'ada' } })
    fireEvent.click(screen.getByRole('button', { name: sitesText('checkSave') }))
    await screen.findByText(sitesText('fillAll', { name: 'C411' }))
    expect(main.callsTo('indexers.saveAccount')).toHaveLength(0)
  })

  it('Next with nothing ticked moves on and adds nothing', async () => {
    await openFrench()
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle('video') })
    expect(main.callsTo('indexers.saveAccount')).toHaveLength(0)
  })

  it('Next with a site ticked but not checked says so, and can go on without it', async () => {
    await openFrench()
    fireEvent.click(c411Box())
    fireEvent.change(field('username')!, { target: { value: 'ada' } })
    next()
    await screen.findByText(tr('setup', 'trackerPending', { names: 'C411' }))
    expect(title()).toBe(stepTitle('trackers'))
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'trackerSkip') }))
    await screen.findByRole('heading', { level: 2, name: stepTitle('video') })
    expect(main.callsTo('indexers.saveAccount')).toHaveLength(0)
  })
})

describe('sites for what you watch or listen to', () => {
  const sitesText = (key: string, options?: Record<string, unknown>) => tr('settings', `sites.${key}`, options)
  const frenchButton = () => screen.getByRole('button', { name: /^French/ })
  const animeButton = () => screen.getByRole('button', { name: new RegExp(`^${sitesText('contents.anime')}`) })
  const nyaaBox = () => screen.getByRole('checkbox', { name: 'Nyaa' }) as HTMLInputElement

  async function openTrackers() {
    start({ downloadMethod: 'torrent' })
    await goTo('trackers')
    await waitFor(() => expect(animeButton()).toBeTruthy())
  }

  it('opens one card at a time across both sections', async () => {
    await openTrackers()
    fireEvent.click(frenchButton())
    fireEvent.click(animeButton())
    expect(animeButton().getAttribute('aria-expanded')).toBe('true')
    expect(frenchButton().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('checkbox', { name: 'C411' })).toBeNull()
    expect(screen.getByText(sitesText('contentAsked.anime'))).toBeTruthy()
    fireEvent.click(frenchButton())
    expect(animeButton().getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByRole('checkbox', { name: 'Nyaa' })).toBeNull()
  })

  it('a tick adds Nyaa at once with no details, and the closed card counts it', async () => {
    await openTrackers()
    fireEvent.click(animeButton())
    fireEvent.click(nyaaBox())
    await waitFor(() => expect(nyaaBox().checked).toBe(true))
    expect(main.callsTo('indexers.saveAccount')).toEqual([{ definitionId: 'nyaasi', credentials: {}, enabled: true }])
    fireEvent.click(animeButton())
    expect(animeButton().textContent).toContain(sitesText('addedShow', { count: 1 }))
  })

  it('every card is closed again when the step is entered with Back', async () => {
    await openTrackers()
    fireEvent.click(animeButton())
    next()
    await screen.findByRole('heading', { level: 2, name: stepTitle('video') })
    back()
    await screen.findByRole('heading', { level: 2, name: stepTitle('trackers') })
    expect(animeButton().getAttribute('aria-expanded')).toBe('false')
    expect(frenchButton().getAttribute('aria-expanded')).toBe('false')
  })
})

describe('finishing', () => {
  async function toLastPage(over: Partial<Settings> = {}) {
    start({ downloadMethod: 'torrent', ...over })
    await goTo('start')
  }
  const done = () => screen.getByRole('button', { name: tr('setup', 'done') })

  it('saves everything once, in one call, and opens the app', async () => {
    await toLastPage()
    fireEvent.click(done())
    fireEvent.click(done())
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(main.callsTo('setup.complete')).toHaveLength(1)
    expect(main.callsTo('setup.complete')[0]).toEqual({ patch: wizardPatch({ ...main.settings, downloadMethod: 'torrent' }) })
  })

  it('carries every answer from earlier pages in the patch, never the debrid account', async () => {
    start({ downloadMethod: 'debrid', debrid: { service: 'realdebrid', account: { username: 'ada', premiumUntil: null, checkedAt: '2026-10-20T10:00:00Z' } } })
    await goTo('resolution')
    fireEvent.click(radio('res-movies', '2160p'))
    await goTo('start')
    fireEvent.click(screen.getByRole('switch'))
    fireEvent.click(done())
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    const { patch } = main.callsTo('setup.complete')[0] as { patch: Record<string, unknown> }
    expect(patch).toMatchObject({
      downloadMethod: 'debrid',
      debrid: { service: 'realdebrid' },
      quality: { video: { resolution: { movies: '2160p', tv: '1080p' } } },
      startAtLogin: true
    })
    expect(patch.debrid).toEqual({ service: 'realdebrid' })
  })

  it('saves the VPN warning switch from the download page', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('method')
    const warning = screen.getByRole('switch', { name: tr('settings', 'download.torrent.vpnWarning') }) as HTMLInputElement
    expect(warning.checked).toBe(true)
    fireEvent.click(warning)
    await goTo('start')
    fireEvent.click(done())
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('setup.complete')[0]).toMatchObject({ patch: { torrent: { vpnWarning: false } } })
  })

  it('writes a key only when one was typed, and skipping both writes none', async () => {
    await toLastPage()
    fireEvent.click(done())
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('settings.setSecret')).toHaveLength(0)
  })

  it('saves the keys that were typed before completing setup', async () => {
    start({ downloadMethod: 'torrent' })
    await goTo('extras')
    fireEvent.change(document.getElementById('extra-tmdbKey')!, { target: { value: ' tmdb-1 ' } })
    await goTo('start')
    fireEvent.click(done())
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.callsTo('settings.setSecret')).toEqual([{ name: 'tmdbKey', value: 'tmdb-1' }])
    const order = main.calls.map((c) => c.method)
    expect(order.indexOf('settings.setSecret')).toBeLessThan(order.indexOf('setup.complete'))
  })

  it('stays on the last page with a plain sentence when saving fails, and can try again', async () => {
    await toLastPage()
    main.failing.set('setup.complete', 'UNKNOWN')
    fireEvent.click(done())
    await screen.findByText(tr('common', 'errors.generic'))
    expect(onDone).not.toHaveBeenCalled()
    main.failing.delete('setup.complete')
    fireEvent.click(done())
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })
})
