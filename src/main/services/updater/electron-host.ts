// The real UpdaterHost: Electron's `app` and electron-updater. Only src/main/services/index.ts
// imports this file; the updater service and its tests use the UpdaterHost interface.
import { execFile, spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { access, constants, lstat } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { app, session } from 'electron'
import { autoUpdater } from 'electron-updater'
import type { AppPaths } from '../../app/paths'
import { chromiumPrivateProxy } from '../../http/electronDns'
import { USER_AGENT } from '../../http/polite'
import { downloadVerified, dropOtherPartials, partialPath } from './download'
import type { NativeUpdater, UpdaterHost } from './host'
import { appBundleOf } from './mac'
import { probeOwnInstall } from './plan'

const run = promisify(execFile)

/** electron-builder writes this file next to the app for deb/rpm/pacman builds (electron-updater reads it too). */
function readPackageType(): string | null {
  if (process.platform !== 'linux' || !app.isPackaged) return null
  try {
    return readFileSync(join(process.resourcesPath, 'package-type'), 'utf8').trim() || null
  } catch {
    return null
  }
}

/**
 * electron-updater sends every request (feed, installer, blockmaps) through this Electron session
 * (NET_SESSION_NAME in electron-updater/out/electronHttpExecutor.js, not exported).
 */
const UPDATER_SESSION = 'electron-updater'

/** The method of electron-updater's HTTP executor that fetches a whole file (builder-util-runtime HttpExecutor.download). */
interface FileDownloader {
  download(url: URL, destination: string, options: { sha512?: string | null }): Promise<string>
}

/** electron-updater's executor (AppUpdater.httpExecutor, not in its types), or an error when a release renamed it. */
function fileDownloader(): FileDownloader {
  const executor: unknown = Reflect.get(autoUpdater, 'httpExecutor')
  if (typeof executor !== 'object' || executor === null || !('download' in executor) || typeof executor.download !== 'function')
    throw new Error('electron-updater has no httpExecutor.download to resume downloads with')
  // Checked above as far as JavaScript can: an object with a download function.
  const downloader = executor as FileDownloader
  return downloader
}

function configureNative(installOnQuit: boolean, updatesDir: string): NativeUpdater {
  autoUpdater.autoDownload = false
  autoUpdater.autoInstallOnAppQuit = installOnQuit
  autoUpdater.allowPrerelease = false
  autoUpdater.allowDowngrade = false
  autoUpdater.requestHeaders = { 'User-Agent': USER_AGENT }
  autoUpdater.logger = console
  const net = session.fromPartition(UPDATER_SESSION, { cache: false })
  return {
    async check(feedUrl, socks) {
      // `socks` is Tor's port or the user's own proxy (builds/source.ts). socks5:// in Chromium hands
      // the host name to the proxy (remote DNS; only the proxy's own name, if any, goes through the
      // app's DoH), and with no DIRECT entry a dead proxy fails the request instead of going around it.
      // Without one, the app's private-DNS proxy, like every session (http/electronDns.ts).
      await net.setProxy(socks ? { mode: 'fixed_servers', proxyRules: `socks5://${socks}` } : chromiumPrivateProxy())
      await net.closeAllConnections()
      autoUpdater.setFeedURL({ provider: 'generic', url: feedUrl })
      const result = await autoUpdater.checkForUpdates()
      return result?.isUpdateAvailable ? { version: result.updateInfo.version } : null
    },
    async download(onProgress, http) {
      const listener = (progress: { percent: number }): void => onProgress(progress.percent / 100)
      // electron-updater 6.8.9 fetches a whole installer in one request and deletes it on any error
      // (AppUpdater.executeDownload), so a break at 97 % started over from 0. For this call its
      // whole-file download goes through downloadVerified instead: resumed from the bytes on disk, on
      // this route and on the next one the builds source tries, checked against the feed's sha512.
      // Its differential (blockmap) requests and its own checks of the result stay as they are.
      const executor = fileDownloader()
      const own = executor.download
      executor.download = async (url, destination, options) => {
        if (!options.sha512) throw new Error('The update feed gives no checksum for the installer')
        const partial = partialPath(updatesDir, basename(url.pathname), options.sha512)
        await dropOtherPartials(updatesDir, partial)
        await downloadVerified({
          http,
          url: url.href,
          dest: destination,
          partial,
          sha512: options.sha512,
          onProgress,
          log: (message) => console.info(`[updater] ${message}`)
        })
        return destination
      }
      autoUpdater.on('download-progress', listener)
      try {
        // The installer comes first (AppUpdater.executeDownload): update-downloaded's downloadedFile.
        const [file] = await autoUpdater.downloadUpdate()
        if (!file) throw new Error('electron-updater downloaded no installer')
        return file
      } finally {
        executor.download = own
        autoUpdater.off('download-progress', listener)
      }
    },
    quitAndInstall() {
      // A failed install (password prompt cancelled, package manager missing) is reported through
      // electron-updater's 'error' event before quitAndInstall returns.
      let failure: Error | null = null
      const onError = (error: Error): void => {
        failure = error
      }
      autoUpdater.once('error', onError)
      try {
        autoUpdater.quitAndInstall(true, true)
      } finally {
        autoUpdater.off('error', onError)
      }
      if (failure) throw failure
    }
  }
}

export function createElectronHost(paths: AppPaths): UpdaterHost {
  const updatesDir = join(paths.userData, 'updates')
  return {
    version: app.getVersion(),
    platform: process.platform,
    arch: process.arch,
    packaged: app.isPackaged,
    appImage: Boolean(process.env.APPIMAGE),
    packageType: readPackageType(),
    updatesDir,
    native: (installOnQuit) => configureNative(installOnQuit, updatesDir),
    async extractZip(zip, destination) {
      await run('ditto', ['-x', '-k', zip, destination])
    },
    bundlePath: () => appBundleOf(process.execPath),
    async canReplace(bundle) {
      try {
        await access(bundle, constants.W_OK)
        await access(dirname(bundle), constants.W_OK)
        return true
      } catch {
        return false
      }
    },
    quitAndRun(command) {
      spawn(command.file, command.args, { detached: true, stdio: 'ignore' }).unref()
      app.quit()
    },
    ownInstall: () => probeOwnInstall({ lstat, executable: (path) => access(path, constants.X_OK) }, process.env.PATH),
    run(command, args) {
      const { promise, resolve, reject } = Promise.withResolvers<number | null>()
      const child = spawn(command, args, { stdio: ['ignore', 'inherit', 'inherit'] })
      child.once('error', reject)
      child.once('exit', resolve)
      return promise
    },
    relaunch() {
      // Not app.relaunch(): Chromium's launcher sets no_new_privs on what it starts, and that flag is
      // inherited for good, so the reopened app could never run pkexec again (exit 127 before any
      // password window: the next update fails). A shell started from here waits for this process to
      // end (the single-instance lock goes with it), then becomes the newly installed app.
      const waitThenOpen = 'pid=$1; shift; while kill -0 "$pid" 2>/dev/null; do sleep 0.2; done; exec "$0" "$@"'
      const args = [process.execPath, String(process.pid), ...process.argv.slice(1)]
      spawn('/bin/sh', ['-c', waitThenOpen, ...args], { detached: true, stdio: 'ignore' }).unref()
      app.quit()
    }
  }
}
