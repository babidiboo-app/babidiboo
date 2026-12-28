import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Settings } from '@shared/types'
import { FakeMain, FRENCH_TRACKER, tr } from '../settings/testkit'
import { SetupWizard, wizardPatch } from './SetupWizard'

let main: FakeMain
let onDone: (settings: Settings) => void

beforeEach(() => {
  main = new FakeMain()
  onDone = vi.fn()
})

const input = (name: string, value: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!
const title = () => screen.getByRole('heading', { level: 2 }).textContent
const nextButton = () => screen.getByRole('button', { name: tr('setup', 'next') })
const backButton = () => screen.getByRole('button', { name: tr('setup', 'back') })
const next = () => fireEvent.click(nextButton())
const done = () => fireEvent.click(screen.getByRole('button', { name: tr('setup', 'done') }))
const stepTitle = (id: string) => (id === 'account' ? tr('setup', 'steps.account.title', { language: 'French' }) : tr('setup', `steps.${id}.title`))
const saved = () => main.callsTo('setup.complete')[0] as { patch: ReturnType<typeof wizardPatch> }

const CONNECTED: Partial<Settings> = {
  debrid: { service: 'realdebrid', account: { username: 'ada', premiumUntil: null, checkedAt: '2026-10-20T10:00:00Z' } }
}

function start(over: Partial<Settings> = {}) {
  render(<SetupWizard initial={{ ...main.settings, ...over }} onDone={onDone} />)
}

/** Clicks Next until the given page shows, and returns the pages passed, that one included. */
async function goTo(id: string) {
  const seen = [title()]
  while (title() !== stepTitle(id)) {
    const before = title()
    expect(nextButton()).toHaveProperty('disabled', false)
    next()
    await waitFor(() => expect(title()).not.toBe(before))
    seen.push(title())
  }
  return seen
}

/** To the end without a debrid service, from the protection page on. */
async function withoutDebrid(choice: 'vpn' | 'none' = 'none') {
  await goTo('protection')
  fireEvent.click(input('protection', choice))
}

async function checkDebridKey(key: string) {
  if (!document.getElementById('debrid-key')) fireEvent.click(screen.getByRole('button', { name: tr('setup', 'byKey') }))
  fireEvent.change(document.getElementById('debrid-key')!, { target: { value: key } })
  fireEvent.click(screen.getByRole('button', { name: tr('settings', 'download.check') }))
}

describe('order and navigation', () => {
  it.each(['vpn', 'none'] as const)('with "%s" asks for no account at all', async (choice) => {
    start()
    await withoutDebrid(choice)
    expect(await goTo('quality')).toEqual(['protection', 'languages', 'quality'].map(stepTitle))
    expect(screen.queryByRole('button', { name: tr('setup', 'next') })).toBeNull()
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch).toMatchObject({ downloadMethod: 'torrent', torrent: { vpnWarning: true } })
  })

  it('with AllDebrid, the answer already picked, asks for its key next', async () => {
    start()
    expect(await goTo('debrid')).toEqual(['language', 'folders', 'protection', 'debrid'].map(stepTitle))
  })

  it('cannot go back from the first page', () => {
    start()
    expect(backButton()).toHaveProperty('disabled', true)
  })

  it('keeps the answers when going back, the VPN one included', async () => {
    start()
    await withoutDebrid('vpn')
    await goTo('languages')
    fireEvent.click(input('content-language', 'de'))
    fireEvent.click(backButton())
    expect(title()).toBe(stepTitle('protection'))
    expect(input('protection', 'vpn').checked).toBe(true)
    next()
    expect(input('content-language', 'de').checked).toBe(true)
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

describe('protection', () => {
  it('warns about fines only when going on without anything', async () => {
    start()
    await goTo('protection')
    expect(input('protection', 'debrid').checked).toBe(true)
    expect(screen.queryByRole('note')).toBeNull()
    fireEvent.click(input('protection', 'vpn'))
    expect(screen.queryByRole('note')).toBeNull()
    fireEvent.click(input('protection', 'none'))
    expect(screen.getByRole('note').textContent).toContain(tr('setup', 'protection.noneWarning'))
  })
})

describe('the debrid key', () => {
  it('blocks Next until the key is checked, and says when it did not work', async () => {
    start()
    await goTo('debrid')
    expect(nextButton()).toHaveProperty('disabled', true)
    await checkDebridKey('nope')
    await screen.findByText(tr('settings', 'download.fail.badKey', { service: 'AllDebrid' }))
    expect(nextButton()).toHaveProperty('disabled', true)
    await checkDebridKey('good')
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    expect(screen.queryByRole('button', { name: tr('setup', 'skip.debrid.go') })).toBeNull()
  })

  it('blocks again when another key is typed, or the service changes', async () => {
    start()
    await goTo('debrid')
    await checkDebridKey('good')
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    fireEvent.click(screen.getByRole('button', { name: tr('signup', 'account.another') }))
    if (!document.getElementById('debrid-key')) fireEvent.click(screen.getByRole('button', { name: tr('setup', 'byKey') }))
    fireEvent.change(document.getElementById('debrid-key')!, { target: { value: 'good ' } })
    expect(nextButton()).toHaveProperty('disabled', true)
    fireEvent.click(input('debrid-service', 'realdebrid'))
    expect(nextButton()).toHaveProperty('disabled', true)
    await checkDebridKey('good')
    await waitFor(() => expect(nextButton()).toHaveProperty('disabled', false))
    expect(main.callsTo('debrid.checkKey').at(-1)).toEqual({ service: 'realdebrid', apiKey: 'good' })
  })

  it('does not ask again for an account that is already connected', async () => {
    start(CONNECTED)
    await goTo('debridConnected')
    expect(nextButton()).toHaveProperty('disabled', false)
  })

  it('signing in to the other service in its own window connects that one', async () => {
    start()
    await goTo('debrid')
    fireEvent.click(within(screen.getByRole('group', { name: 'Real-Debrid' })).getByRole('button'))
    const { debrid } = CONNECTED
    main.emit('settings.changed', { ...main.settings, debrid: debrid! })
    main.emit('signup.changed', { site: 'realdebrid', step: 'allow', page: { url: '', status: 'ready', blocked: null }, link: { state: 'connected' } })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(title()).toBe(stepTitle('debridConnected'))
    await goTo('quality')
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch.debrid).toEqual({ service: 'realdebrid' })
  })

  it('can be left for later: downloads go direct and the page is gone', async () => {
    start()
    await goTo('debrid')
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'skip.debrid.go') }))
    expect(title()).toBe(stepTitle('languages'))
    fireEvent.click(backButton())
    expect(title()).toBe(stepTitle('protection'))
    expect(input('protection', 'none').checked).toBe(true)
    await goTo('quality')
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch.downloadMethod).toBe('torrent')
  })
})

describe('content languages', () => {
  const field = (name: string) => document.getElementById(`setup-${FRENCH_TRACKER.id}-${name}`) as HTMLInputElement
  const check = () => fireEvent.click(screen.getByRole('button', { name: tr('settings', 'sites.checkSave') }))
  const fill = (password: string) => {
    fireEvent.change(field('username'), { target: { value: 'ada' } })
    fireEvent.change(field('password'), { target: { value: password } })
  }
  async function openLanguages() {
    start()
    await withoutDebrid()
    await goTo('languages')
  }

  it('"No" is the answer already there, and ticking it clears the others', async () => {
    await openLanguages()
    expect(input('content-language', 'none').checked).toBe(true)
    fireEvent.click(input('content-language', 'fr'))
    fireEvent.click(input('content-language', 'de'))
    expect(input('content-language', 'none').checked).toBe(false)
    fireEvent.click(input('content-language', 'none'))
    expect(input('content-language', 'fr').checked).toBe(false)
    expect(input('content-language', 'de').checked).toBe(false)
    expect(await goTo('quality')).toEqual(['languages', 'quality'].map(stepTitle))
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch.languages).toEqual(main.settings.languages)
  })

  it('a language with no site of its own asks for nothing, and is saved', async () => {
    await openLanguages()
    fireEvent.click(input('content-language', 'de'))
    expect(await goTo('quality')).toEqual(['languages', 'quality'].map(stepTitle))
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch.languages).toMatchObject({
      audio: [
        { lang: 'original', need: 'must' },
        { lang: 'de', need: 'nice' }
      ],
      playsFirst: 'original'
    })
  })

  it('French asks for the C411 account and goes on only once the site accepted it', async () => {
    await openLanguages()
    fireEvent.click(input('content-language', 'fr'))
    await goTo('account')
    expect(nextButton()).toHaveProperty('disabled', true)
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'byKey') }))
    main.refusing.add('c411')
    fill('wrong')
    check()
    await screen.findByText(tr('settings', 'sites.checkRefused', { name: 'C411' }))
    expect(field('username').value).toBe('ada')
    expect(nextButton()).toHaveProperty('disabled', true)
    main.refusing.delete('c411')
    fill('secret')
    check()
    await screen.findByText(tr('setup', 'account.saved', { name: 'C411' }))
    expect(main.callsTo('indexers.saveAccount').at(-1)).toEqual({ definitionId: 'c411', credentials: { username: 'ada', password: 'secret' }, enabled: true })
    expect(await goTo('quality')).toEqual(['account', 'quality'].map(stepTitle))
  })

  it('the key copied in the sign-up window connects C411 and closes it', async () => {
    await openLanguages()
    fireEvent.click(input('content-language', 'fr'))
    await goTo('account')
    fireEvent.click(screen.getByRole('button', { name: tr('signup', 'choice.signin.go') }))
    main.emit('signup.changed', { site: 'c411', step: 'connect', page: { url: '', status: 'ready', blocked: null }, link: null })
    const overlay = within(screen.getByRole('dialog'))
    for (const name of ['username', 'password']) {
      fireEvent.change(document.getElementById(`signup-c411-${name}`)!, { target: { value: 'ada' } })
    }
    fireEvent.click(overlay.getByRole('button', { name: tr('settings', 'sites.checkSave') }))
    await screen.findByText(tr('setup', 'account.saved', { name: 'C411' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(nextButton()).toHaveProperty('disabled', false)
  })

  it('an account babidiboo saved itself counts, even once the sign-up window is closed', async () => {
    await openLanguages()
    fireEvent.click(input('content-language', 'fr'))
    await goTo('account')
    main.emit('indexers.accountSaved', { id: 7, definitionId: 'c411', name: 'C411', enabled: true, private: true })
    await screen.findByText(tr('setup', 'account.saved', { name: 'C411' }))
    expect(nextButton()).toHaveProperty('disabled', false)
  })

  it('the account can be left for later, and French is still wanted', async () => {
    await openLanguages()
    fireEvent.click(input('content-language', 'fr'))
    await goTo('account')
    fireEvent.click(screen.getByRole('button', { name: tr('setup', 'skip.account.go') }))
    await goTo('quality')
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(main.accounts).toEqual([])
    expect(saved().patch.languages?.audio).toContainEqual({ lang: 'fr', need: 'nice' })
  })
})

describe('quality', () => {
  it('shows only our defaults until Customize, and keeps the choices on Back', async () => {
    start()
    await withoutDebrid()
    await goTo('quality')
    expect(input('res-tv', '1080p')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: tr('settings', 'quality.customize') }))
    expect(input('res-movies', '1080p').checked).toBe(true)
    fireEvent.click(input('res-tv', '720p'))
    fireEvent.click(backButton())
    next()
    expect(input('res-tv', '720p').checked).toBe(true)
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch.quality).toMatchObject({ video: { resolution: { movies: '1080p', tv: '720p' } } })
  })
})

describe('finishing', () => {
  async function toLastPage() {
    start()
    await withoutDebrid()
    await goTo('quality')
  }

  it('saves everything once, in one call, and opens the app', async () => {
    await toLastPage()
    done()
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
    expect(main.callsTo('setup.complete')).toEqual([{ patch: wizardPatch({ ...main.settings, downloadMethod: 'torrent' }) }])
  })

  it('never sends the debrid account, which main already holds', async () => {
    start(CONNECTED)
    await goTo('quality')
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(saved().patch.downloadMethod).toBe('debrid')
    expect(saved().patch.debrid).toEqual({ service: 'realdebrid' })
  })

  it('stays on the last page with a plain sentence when saving fails, and can try again', async () => {
    await toLastPage()
    main.failing.set('setup.complete', 'UNKNOWN')
    done()
    await screen.findByText(tr('common', 'errors.generic'))
    expect(onDone).not.toHaveBeenCalled()
    main.failing.delete('setup.complete')
    done()
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1))
  })
})
