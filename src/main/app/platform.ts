// The few Electron calls the IPC handlers need, behind an interface so handlers and services run
// in plain-Node tests. src/main/index.ts builds the real one from Electron modules.
import { downloadPageUrl } from '@shared/builds'
import type { AppInfo } from '@shared/types'

export interface Platform {
  appInfo(): AppInfo
  /** Native folder picker; null when cancelled. */
  pickFolder(title: string, defaultPath: string): Promise<string | null>
  /**
   * Shows a file or folder selected in the system file manager (Explorer, Finder, or on Linux the
   * one owning org.freedesktop.FileManager1 on D-Bus). Rejects when the path no longer exists.
   */
  revealPath(path: string): Promise<void>
  openExternal(url: string): Promise<void>
  /** Opens the folder holding the app's log files (app/logFile.ts) in the system file manager. */
  openLogFolder(): Promise<void>
  /** Why this run may not open the builds web address (webDoorRefusal), or null when it may. */
  webRefused: string | null
}

/** Hosts the app may always open in the browser: the account and key pages of the how-to windows, and the export pages of Import. */
export const EXTERNAL_HOSTS: Record<string, true> = {
  'real-debrid.com': true,
  'alldebrid.com': true,
  'www.themoviedb.org': true,
  'fanart.tv': true,
  'c411.org': true,
  'z-lib.gd': true,
  'www.spotify.com': true,
  'www.deezer.com': true,
  'www.amazon.com': true,
  'www.amazon.fr': true,
  'www.amazon.de': true,
  'www.amazon.nl': true
}

/** The download page's host: opened only when Platform.webRefused is null. */
export const BUILDS_HOST = new URL(downloadPageUrl()).hostname
