import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { downloadPageUrl } from '@shared/builds'
import type { UpdateStatus } from '@shared/types'
import { NavProvider, useNav } from '../../app/nav'
import { MessageBar } from '../../components/MessageBar'
import { UpdateWindow } from '../../components/UpdateWindow'
import { FakeMain, renderEn, tr } from './testkit'
import { SettingsScreen } from './SettingsScreen'

let main: FakeMain

beforeEach(() => {
  main = new FakeMain()
})

/** Opens Settings and returns the Version and updates block once it shows the running version. */
async function block() {
  renderEn(<SettingsScreen />)
  fireEvent.click(await screen.findByRole('tab', { name: tr('settings', 'tabs.updates') }))
  const heading = await screen.findByRole('heading', { name: tr('settings', 'updates.title') })
  const section = heading.closest('section')!
  await within(section).findByText(tr('settings', 'updates.version', { version: '0.1.1' }))
  return within(section)
}

const show = (status: UpdateStatus) => main.emit('updates.status', status)

describe('Settings › Version and updates', () => {
  it('shows the running version and checks when asked', async () => {
    const b = await block()
    expect(b.getByText(tr('settings', 'updates.auto'))).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: tr('settings', 'updates.check') }))
    await waitFor(() => expect(main.callsTo('updates.check')).toHaveLength(1))
  })

  it('opens the log folder, whatever the updater is doing', async () => {
    const b = await block()
    show({ state: 'checking' })
    fireEvent.click(b.getByRole('button', { name: tr('settings', 'updates.openLogs') }))
    await waitFor(() => expect(main.callsTo('app.openLogFolder')).toHaveLength(1))
  })

  it('says the bundled ffmpeg is GPL and opens the download page that holds its source', async () => {
    const b = await block()
    expect(b.getByText(tr('settings', 'updates.appLicence'))).toBeTruthy()
    expect(b.getByText(tr('settings', 'updates.ffmpegLicence'))).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: tr('settings', 'updates.ffmpegSource') }))
    await waitFor(() => expect(main.callsTo('app.openExternal')).toEqual([{ url: downloadPageUrl() }]))
  })

  it('walks checking → downloading with progress → ready, live from main', async () => {
    const b = await block()
    show({ state: 'checking' })
    expect(b.getByText(tr('settings', 'updates.checking'))).toBeTruthy()
    expect(b.queryByRole('button', { name: tr('settings', 'updates.check') })).toBeNull()

    show({ state: 'downloading', version: '0.2.0', progress: 0.45 })
    expect(b.getByText(tr('settings', 'updates.downloading', { version: '0.2.0' }))).toBeTruthy()
    expect(b.getByRole('progressbar').getAttribute('aria-valuenow')).toBe('45')
    expect(b.getByText('45%')).toBeTruthy()

    show({ state: 'ready', version: '0.2.0', needsPassword: false })
    expect(b.getByText(tr('settings', 'updates.ready', { version: '0.2.0' }))).toBeTruthy()
    expect(b.queryByText(tr('settings', 'updates.password'))).toBeNull()
    fireEvent.click(b.getByRole('button', { name: tr('settings', 'updates.restart') }))
    await waitFor(() => expect(main.callsTo('updates.install')).toHaveLength(1))
  })

  it('offers "Download update" for a version waiting (an ignored one too), with no window', async () => {
    main.updateStatus = { state: 'available', version: '0.2.0' }
    const b = await block()
    expect(await b.findByText(tr('settings', 'updates.available', { version: '0.2.0' }))).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: tr('settings', 'updates.download') }))
    await waitFor(() => expect(main.callsTo('updates.download')).toEqual([{ fromPrompt: false }]))
  })

  it('says "Install now" when installing asks for the password', async () => {
    const b = await block()
    show({ state: 'ready', version: '0.2.0', needsPassword: true })
    expect(b.getByRole('button', { name: tr('settings', 'updates.install') })).toBeTruthy()
  })

  it('says the newest version is installed after a check that found nothing', async () => {
    main.updateStatus = { state: 'upToDate' }
    const b = await block()
    expect(await b.findByText(tr('settings', 'updates.upToDate'))).toBeTruthy()
    expect(b.getByRole('button', { name: tr('settings', 'updates.check') })).toBeTruthy()
  })

  it('says why a restart has to wait while something downloads, without calling it a failure', async () => {
    const b = await block()
    show({ state: 'ready', version: '0.2.0', needsPassword: false, waitsForDownloads: true })
    expect(b.getByText(tr('settings', 'updates.waitsForDownloads'))).toBeTruthy()
    expect(b.queryByRole('alert')).toBeNull()
    expect(b.getByRole('button', { name: tr('settings', 'updates.restart') })).toBeTruthy()
  })

  it('warns about the password on deb/rpm/Arch, and offers the download page when installing failed', async () => {
    const b = await block()
    show({ state: 'ready', version: '0.2.0', needsPassword: true, installFailed: true })
    expect(b.getByText(tr('settings', 'updates.password'))).toBeTruthy()
    expect(b.getByRole('alert').textContent).toBe(tr('settings', 'updates.installFailed'))
    expect(b.getByRole('button', { name: tr('settings', 'updates.install') })).toBeTruthy()
    fireEvent.click(b.getByRole('button', { name: tr('settings', 'updates.downloadPage') }))
    await waitFor(() => expect(main.callsTo('app.openExternal')).toEqual([{ url: downloadPageUrl() }]))
  })

  it('points to the download page when this copy cannot install the new version itself', async () => {
    const b = await block()
    show({ state: 'manual', version: '0.2.0' })
    expect(b.getByText(tr('settings', 'updates.manual', { version: '0.2.0' }))).toBeTruthy()
    expect(b.getByRole('button', { name: tr('settings', 'updates.downloadPage') })).toBeTruthy()
    // Once next to the download page button, once next to the ffmpeg source link.
    expect(b.getAllByText(tr('settings', 'guideCode'))).toHaveLength(2)
  })

  it('says a copy that cannot update itself gets new versions from the download page, with no check button', async () => {
    main.updateStatus = { state: 'unsupported' }
    const b = await block()
    expect(await b.findByText(tr('settings', 'updates.unsupported'))).toBeTruthy()
    expect(b.getByRole('button', { name: tr('settings', 'updates.downloadPage') })).toBeTruthy()
    expect(b.queryByRole('button', { name: tr('settings', 'updates.check') })).toBeNull()
  })

  it('says a failed check in plain words, never the raw reason, and lets the person try again', async () => {
    const b = await block()
    show({ state: 'failed', message: 'ECONNREFUSED 127.0.0.1:9150' })
    expect(b.getByRole('alert').textContent).toBe(tr('settings', 'updates.failed'))
    expect(b.queryByText(/ECONNREFUSED/)).toBeNull()
    expect(b.getByRole('button', { name: tr('settings', 'updates.check') })).toBeTruthy()
  })
})

describe('message bar', () => {
  it('a ready update says so once with a Restart to update button that installs', async () => {
    renderEn(
      <NavProvider>
        <MessageBar visible onHide={() => {}} />
      </NavProvider>
    )
    main.emit('notes.push', { id: 'update-ready-0.2.0', level: 'info', key: 'common:update.ready', params: { version: '0.2.0' }, action: 'update' })
    expect(screen.getByText(tr('common', 'update.ready', { version: '0.2.0' }))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: tr('common', 'bar.restartToUpdate') }))
    await waitFor(() => expect(main.callsTo('updates.install')).toHaveLength(1))
  })

  /** The Settings screen when the router is on it, remounted on every visit as the app does. */
  function SettingsWhenOpen() {
    const { place } = useNav()
    return place.screen === 'settings' ? <SettingsScreen key={JSON.stringify(place.params)} /> : null
  }

  it('an update that does not install opens Settings on Version and updates, whatever tab was last open', async () => {
    sessionStorage.setItem('babidiboo.settings.tab', 'sites')
    main.failing.set('updates.install', 'UNKNOWN')
    renderEn(
      <NavProvider initial="movies">
        <MessageBar visible onHide={() => {}} />
        <SettingsWhenOpen />
      </NavProvider>
    )
    main.emit('notes.push', { id: 'update-ready-0.2.0', level: 'info', key: 'common:update.ready', params: { version: '0.2.0' }, action: 'update' })
    fireEvent.click(screen.getByRole('button', { name: tr('common', 'bar.restartToUpdate') }))
    expect(await screen.findByRole('tab', { name: tr('settings', 'tabs.updates'), selected: true })).toBeTruthy()
    expect(screen.getByRole('heading', { name: tr('settings', 'updates.title') })).toBeTruthy()
    expect(screen.queryByRole('heading', { name: tr('settings', 'sites.title') })).toBeNull()

    // Looking elsewhere, then failing again, brings Version and updates back.
    fireEvent.click(screen.getByRole('tab', { name: tr('settings', 'sites.title') }))
    fireEvent.click(screen.getByRole('button', { name: tr('common', 'bar.restartToUpdate') }))
    expect(await screen.findByRole('tab', { name: tr('settings', 'tabs.updates'), selected: true })).toBeTruthy()
  })
})

describe('update windows', () => {
  /** Renders the windows and lets their first calls (running version, waiting window) answer. */
  async function windowOn() {
    renderEn(<UpdateWindow />)
    await act(async () => {})
  }
  const dialog = () => within(screen.getByRole('dialog'))

  it('window 1 waiting when the screen loads: version, Download update, Remind me later, Ignore this update', async () => {
    main.updatePrompt = { kind: 'available', version: '0.2.0', needsPassword: false }
    await windowOn()
    expect(await screen.findByRole('dialog', { name: tr('common', 'update.availableTitle') })).toBeTruthy()
    expect(dialog().getByText(tr('common', 'update.availableText', { version: '0.2.0', current: '0.1.1' }))).toBeTruthy()
    expect(dialog().getByRole('button', { name: tr('common', 'update.later') })).toBeTruthy()
    expect(dialog().getByRole('button', { name: tr('common', 'update.ignore') })).toBeTruthy()
    expect(document.activeElement?.textContent).toBe(tr('common', 'update.download'))
  })

  it('Download update downloads with progress in the window, then window 2 takes its place', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'available', version: '0.2.0', needsPassword: false })
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.download') }))
    await waitFor(() => expect(main.callsTo('updates.download')).toEqual([{ fromPrompt: true }]))
    main.emit('updates.status', { state: 'downloading', version: '0.2.0', progress: 0.3 })
    expect(screen.getByRole('dialog', { name: tr('common', 'update.downloadingTitle') })).toBeTruthy()
    expect(dialog().getByRole('progressbar').getAttribute('aria-valuenow')).toBe('30')

    main.emit('updates.prompt', { kind: 'ready', version: '0.2.0', needsPassword: true })
    expect(screen.getByRole('dialog', { name: tr('common', 'update.readyTitle') })).toBeTruthy()
    expect(dialog().getByText(tr('common', 'update.password'))).toBeTruthy()
  })

  it('a failed download says so plainly', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'available', version: '0.2.0', needsPassword: false })
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.download') }))
    main.emit('updates.status', { state: 'failed', message: 'socket hang up' })
    expect(dialog().getByRole('alert').textContent).toBe(tr('common', 'update.downloadFailed'))
    expect(screen.queryByText(/socket/)).toBeNull()
  })

  it('Install now installs; a refused password says so, the window stays and offers the download page', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'ready', version: '0.2.0', needsPassword: true })
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.install') }))
    await waitFor(() => expect(main.callsTo('updates.install')).toHaveLength(1))
    main.emit('updates.status', { state: 'ready', version: '0.2.0', needsPassword: true, installFailed: true })
    expect(dialog().getByRole('alert').textContent).toBe(tr('common', 'update.installFailed'))
    expect(dialog().getByRole('button', { name: tr('common', 'update.install') })).toBeTruthy()
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.downloadPage') }))
    await waitFor(() => expect(main.callsTo('app.openExternal')).toEqual([{ url: downloadPageUrl() }]))
  })

  it('Install now while something downloads says why it waits, and the window stays', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'ready', version: '0.2.0', needsPassword: false })
    main.emit('updates.status', { state: 'ready', version: '0.2.0', needsPassword: false, waitsForDownloads: true })
    expect(dialog().getByText(tr('common', 'update.waitsForDownloads'))).toBeTruthy()
    expect(dialog().getByRole('button', { name: tr('common', 'update.install') })).toBeTruthy()
  })

  it('Remind me later and Ignore this update answer for that version and close the window', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'ready', version: '0.2.0', needsPassword: false })
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.later') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    main.emit('updates.prompt', { kind: 'available', version: '0.3.0', needsPassword: false })
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.ignore') }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(main.callsTo('updates.later')).toEqual([{ version: '0.2.0' }]))
    expect(main.callsTo('updates.ignore')).toEqual([{ version: '0.3.0' }])
  })

  it('closing the window with Escape counts as Remind me later', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'available', version: '0.2.0', needsPassword: false })
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(main.callsTo('updates.later')).toEqual([{ version: '0.2.0' }]))
  })

  it('a Mac outside Applications gets the download page instead of a download', async () => {
    await windowOn()
    main.emit('updates.prompt', { kind: 'manual', version: '0.2.0', needsPassword: false })
    expect(await dialog().findByText(tr('common', 'update.manualText', { version: '0.2.0', current: '0.1.1' }))).toBeTruthy()
    fireEvent.click(dialog().getByRole('button', { name: tr('common', 'update.downloadPage') }))
    await waitFor(() => expect(main.callsTo('app.openExternal')).toEqual([{ url: downloadPageUrl() }]))
  })
})
