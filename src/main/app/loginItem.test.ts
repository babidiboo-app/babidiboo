import { lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings, type Settings } from '@shared/types/settings'
import { createEventBus, type EventBus } from './events'
import { keepLoginItem, LOGIN_FLAG, type LoginItemDeps } from './loginItem'

let dir: string
let events: EventBus
let current: Settings
let setLoginItemSettings: ReturnType<typeof vi.fn<LoginItemDeps['setLoginItemSettings']>>

const entryPath = () => join(dir, 'autostart', 'babidiboo.desktop')
const entry = () => readFile(entryPath(), 'utf8').catch(() => null)

function keep(over: Partial<LoginItemDeps> = {}) {
  return keepLoginItem({
    platform: 'linux',
    packaged: true,
    program: '/opt/babidiboo/babidiboo',
    configHome: dir,
    setLoginItemSettings,
    settings: { get: () => current },
    events,
    ...over
  })
}

function change(patch: Partial<Settings>): void {
  current = { ...current, ...patch }
  events.emit('settings.changed', current)
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'babi-login-'))
  events = createEventBus()
  current = defaultSettings({ movies: '/m', tv: '/t', music: '/s', books: '/b' })
  setLoginItemSettings = vi.fn<LoginItemDeps['setLoginItemSettings']>()
})
afterEach(() => rm(dir, { recursive: true, force: true }))

describe.each(['win32', 'darwin'] as const)('the login item on %s', (platform) => {
  it('follows the switch at once, on and off', () => {
    keep({ platform })
    setLoginItemSettings.mockClear()
    change({ startAtLogin: true })
    expect(setLoginItemSettings.mock.calls).toEqual([[{ openAtLogin: true, args: [LOGIN_FLAG] }]])
    change({ startAtLogin: false })
    expect(setLoginItemSettings).toHaveBeenLastCalledWith({ openAtLogin: false, args: [LOGIN_FLAG] })
  })

  it('is left alone when another setting changes', () => {
    current = { ...current, startAtLogin: true }
    keep({ platform })
    setLoginItemSettings.mockClear()
    change({ showMessageBar: !current.showMessageBar })
    expect(setLoginItemSettings).not.toHaveBeenCalled()
  })
})

describe('the autostart entry on Linux', () => {
  it('appears when the switch goes on and is gone when it goes off', async () => {
    keep()
    expect(await readdir(dir)).toEqual([])
    change({ startAtLogin: true })
    expect(await entry()).toBe(
      '[Desktop Entry]\nType=Application\nName=babidiboo\nExec="/opt/babidiboo/babidiboo" --started-at-login\nIcon=babidiboo\nTerminal=false\n'
    )
    change({ startAtLogin: false })
    expect(await entry()).toBeNull()
    expect(setLoginItemSettings).not.toHaveBeenCalled()
  })

  it('is left alone when another setting changes', async () => {
    keep()
    change({ startAtLogin: true })
    await writeFile(entryPath(), 'edited')
    change({ showMessageBar: !current.showMessageBar })
    expect(await entry()).toBe('edited')
  })

  it('is written at start-up when the switch was already on, for the program as it is now', async () => {
    current = { ...current, startAtLogin: true }
    keep({ program: '/home/user/Apps/babidiboo-1.0.0-x86_64.AppImage' })
    keep({ program: '/home/user/My Apps/babidiboo-1.1.0-x86_64.AppImage' })
    expect(await entry()).toContain('Exec="/home/user/My Apps/babidiboo-1.1.0-x86_64.AppImage" --started-at-login\n')
  })

  it('follows an AppImage that an update renames, only while the switch is on', async () => {
    const item = keep({ program: '/apps/babidiboo-1.0.0-x86_64.AppImage' })
    item.programMoved('/apps/babidiboo-1.1.0-x86_64.AppImage')
    expect(await entry()).toBeNull()
    change({ startAtLogin: true })
    item.programMoved('/apps/babidiboo-1.2.0-x86_64.AppImage')
    expect(await entry()).toContain('Exec="/apps/babidiboo-1.2.0-x86_64.AppImage" --started-at-login\n')
  })

  it('keeps an entry the user added while the switch is off', async () => {
    await mkdir(join(dir, 'autostart'))
    await writeFile(entryPath(), '[Desktop Entry]\nExec=babidiboo\n')
    keep()
    expect(await entry()).toBe('[Desktop Entry]\nExec=babidiboo\n')
  })

  it('replaces a link without writing to the file it points at', async () => {
    const target = join(dir, 'package.desktop')
    await writeFile(target, 'package')
    await mkdir(join(dir, 'autostart'))
    await symlink(target, entryPath())
    keep()
    change({ startAtLogin: true })
    expect(await readFile(target, 'utf8')).toBe('package')
    expect((await lstat(entryPath())).isSymbolicLink()).toBe(false)
  })
})

it.each(['linux', 'win32', 'darwin'] as const)('a development run on %s registers nothing', async (platform) => {
  current = { ...current, startAtLogin: true }
  keep({ platform, packaged: false }).programMoved('/elsewhere/electron')
  change({ startAtLogin: false })
  change({ startAtLogin: true })
  expect(await readdir(dir)).toEqual([])
  expect(setLoginItemSettings).not.toHaveBeenCalled()
})
