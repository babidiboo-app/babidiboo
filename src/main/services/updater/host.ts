// Everything the updater needs from the machine and from Electron, behind one interface so the
// service runs in plain-Node tests. The real implementation is electron-host.ts.
import type { PoliteClient } from '../../http/polite'
import type { SwapCommand } from './mac'
import type { OwnInstallFacts } from './plan'

/** electron-updater, driven in two steps so the service decides when to download. */
export interface NativeUpdater {
  /**
   * Points electron-updater at the builds folder and checks it; null when it offers nothing newer.
   * `socks` set: electron-updater's own requests (this check and the download after it) go through
   * that SOCKS5 address, host names resolved by the proxy; null: the system's normal connection.
   */
  check(feedUrl: string, socks: string | null): Promise<{ version: string } | null>
  /**
   * Downloads what check() found; `onProgress` gets 0..1. Resolves with the downloaded installer's absolute path.
   * The installer itself comes through `http` (the route's client, so the same way as the feed), resumed
   * after a break (download.ts); electron-updater still picks the file, checks it and installs it.
   */
  download(onProgress: (fraction: number) => void, http: PoliteClient): Promise<string>
  /**
   * Installs and restarts through electron-updater. Throws when it cannot (password refused, package
   * manager missing).
   */
  quitAndInstall(): void
}

export interface UpdaterHost {
  /** The running app's version (app.getVersion()). */
  version: string
  platform: NodeJS.Platform
  arch: string
  packaged: boolean
  /** APPIMAGE environment variable present. */
  appImage: boolean
  /** <resources>/package-type written by electron-builder for deb/rpm/pacman builds, else null. */
  packageType: string | null
  /** Folder for downloaded updates and the partial file of a broken download; emptied of older ones before each download. */
  updatesDir: string
  /** Loads electron-updater configured for background download. `installOnQuit`: install when the app quits. */
  native(installOnQuit: boolean): NativeUpdater
  /** Unzips a macOS build (keeps symlinks and signatures). */
  extractZip(zip: string, destination: string): Promise<void>
  /** The installed .app bundle, or null when not running from one. */
  bundlePath(): string | null
  /** True when the bundle and its folder can be written by this user. */
  canReplace(bundle: string): Promise<boolean>
  /** Starts the swap command detached, then quits the app. */
  quitAndRun(command: SwapCommand): void
  /** What babidiboo's own deb/rpm/pacman password window needs, looked up now (plan.ts › probeOwnInstall). */
  ownInstall(): Promise<OwnInstallFacts>
  /** Runs `command` and resolves with its exit code (null when a signal ended it); rejects when it cannot start. */
  run(command: string, args: string[]): Promise<number | null>
  /** Quits, and opens the app again once it has quit (the newly installed version). */
  relaunch(): void
}
