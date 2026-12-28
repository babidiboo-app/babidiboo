// The "open when the computer starts" switch (Settings, startAtLogin), carried to the system: at start-up
// and as soon as it changes. Windows and macOS keep a list Electron writes to. On Linux Electron's call does
// nothing, so an XDG autostart entry is written when the switch is on and removed when it is off.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { EventMap } from '@shared/ipc/events'
import type { SettingsService } from '../services/settings'
import { DESKTOP_ID, execArg } from './desktopEntry'
import type { EventBus } from './events'

/** On the command line of a start the system made at login: the window stays in the tray. */
export const LOGIN_FLAG = '--started-at-login'

export interface LoginItemDeps {
  platform: NodeJS.Platform
  /** A development run changes nothing: its program is Electron itself, and the installed app owns the entry. */
  packaged: boolean
  /** What starts the installed app. For an AppImage its own file (APPIMAGE), never the temporary mount. */
  program: string
  /** XDG_CONFIG_HOME, normally ~/.config. Only read on Linux. */
  configHome: string
  /** Electron's app.setLoginItemSettings (Windows and macOS). */
  setLoginItemSettings(settings: { openAtLogin: boolean; args: string[] }): void
  settings: Pick<SettingsService, 'get'>
  events: EventBus
}

export interface LoginItem {
  /** The program now has another path: an entry that is on follows it. */
  programMoved(program: string): void
}

export function renderAutostartEntry(program: string): string {
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Name=babidiboo',
    `Exec=${execArg(program)} ${LOGIN_FLAG}`,
    `Icon=${DESKTOP_ID}`,
    'Terminal=false',
    ''
  ].join('\n')
}

function readEntry(file: string): string | null {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return null
  }
}

function setAutostartEntry(configHome: string, program: string, on: boolean): void {
  const dir = join(configHome, 'autostart')
  const file = join(dir, `${DESKTOP_ID}.desktop`)
  const held = readEntry(file)
  if (!on) {
    // Only an entry written here is removed; one the user added through the desktop's own settings stays.
    if (held?.includes(LOGIN_FLAG)) rmSync(file)
    return
  }
  const entry = renderAutostartEntry(program)
  if (held === entry) return
  mkdirSync(dir, { recursive: true })
  // Removed first: a desktop may have put a link to the package's own entry here, and writing would follow it.
  rmSync(file, { force: true })
  writeFileSync(file, entry)
}

/**
 * Applies the switch now and on every change of it. Applying it at start-up too repairs an entry whose program
 * moved, and gives one to an install where the switch was turned on before it had any effect.
 */
export function keepLoginItem(deps: LoginItemDeps): LoginItem {
  if (!deps.packaged) return { programMoved() {} }
  let program = deps.program
  let on = deps.settings.get().startAtLogin

  // Synchronous, so quick changes land in order and a move reported while the app quits is still written.
  const apply = (): void => {
    try {
      if (deps.platform === 'linux') setAutostartEntry(deps.configHome, program, on)
      else deps.setLoginItemSettings({ openAtLogin: on, args: [LOGIN_FLAG] })
    } catch (error) {
      console.error('[babidiboo] could not change whether the app opens at login', error)
    }
  }

  apply()
  deps.events.subscribe((event, payload) => {
    if (event !== 'settings.changed') return
    // The generic listener does not narrow the payload by its event name; this event carries the settings.
    const next = (payload as EventMap['settings.changed']).startAtLogin
    if (next === on) return
    on = next
    apply()
  })
  return {
    programMoved(moved) {
      program = moved
      apply()
    }
  }
}
