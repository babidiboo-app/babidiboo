// Electron main: one instance, one window, tray. Closing the window hides it to the tray so
// downloads and seeding continue; Quit is only in the tray menu (SPEC L20-24).
import { readFileSync } from 'node:fs'
import { access } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, nativeTheme, powerMonitor, protocol, safeStorage, shell, Tray } from 'electron'
import { autoUpdater } from 'electron-updater'
import { AppError, isAppError } from '@shared/errors'
import { IPC_CALL, IPC_EVENT, type IpcEventMessage } from '@shared/ipc/channels'
import { openDatabase } from './db/database'
import { migrate } from './db/migrate'
import { repairAppImageEnv } from './app/appImageEnv'
import { ensureDesktopEntry, parseDataDirs } from './app/desktopEntry'
import { createEventBus } from './app/events'
import { createMainTranslator } from './app/i18n'
import { createLogFile, createRedactor, describeError, teeConsole } from './app/logFile'
import { keepLoginItem, LOGIN_FLAG } from './app/loginItem'
import type { AppPaths } from './app/paths'
import type { Platform } from './app/platform'
import { createImageHandler, IMAGE_SCHEME } from './app/protocol'
import { buildsRefusal, webDoorRefusal } from './app/web-door'
import { bootstrapChromiumDns, electronDnsHost, routeChromiumThrough, routeFetchThrough } from './http/electronDns'
import { createPoliteClient, fetchTransport } from './http/polite'
import { createPrivateDns } from './http/privateDns'
import { createElectronDriver } from './services/cloudflare/electron-driver'
import { createHandlers } from './ipc/handlers'
import { createDispatch } from './ipc/registry'
import { createServices } from './services'
import { createElectronSignupBrowser } from './services/signup/electron-view'
import { createSettingsService, platformDefaults } from './services/settings'
import { createTmdbImageSource } from './services/tmdb'
import { createSecretStore, type SecretStore } from './services/settings/secrets'

// First: programs the app starts (file manager, browser, helpers) get the session's environment, not the AppImage's.
repairAppImageEnv()
protocol.registerSchemesAsPrivileged([{ scheme: IMAGE_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])
bootstrapChromiumDns()

let window: BrowserWindow | null = null
let tray: Tray | null = null
let quitting = false
// Packaged: inside app.asar (out/main -> ../../resources). Dev: the checkout's resources/.
const RESOURCES = join(__dirname, '../../resources')
const ICONS = join(RESOURCES, 'icons')

function createWindow(): BrowserWindow {
  // The app is dark only. On Windows the native title bar follows the system theme unless told
  // otherwise, which left a white bar above the dark window. Linux and macOS keep their own chrome.
  if (process.platform === 'win32') nativeTheme.themeSource = 'dark'
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 960,
    minHeight: 600,
    show: false,
    backgroundColor: '#1c1f21',
    autoHideMenuBar: true,
    title: 'babidiboo',
    // Windows and X11 take the window icon from here; Wayland takes it from the desktop entry
    // (ensureDesktopEntry below, or the one a package installs).
    icon: join(RESOURCES, 'icon.png'),
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false
    }
  })
  win.once('ready-to-show', () => {
    // Started at login: stay in the tray until the user opens the window.
    if (!process.argv.includes(LOGIN_FLAG)) win.show()
    console.log('[babidiboo] window ready')
  })
  win.on('close', (event) => {
    if (quitting) return
    event.preventDefault()
    win.hide()
  })
  // Links never open inside the app.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  win.webContents.on('will-navigate', (event) => event.preventDefault())
  if (process.env.ELECTRON_RENDERER_URL) void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  else void win.loadFile(join(__dirname, '../renderer/index.html'))
  return win
}

/**
 * Linux only. A deb/rpm/pacman package ships the desktop entry; an AppImage or a dev run does not,
 * and the Wayland taskbar then shows a generic logo. Failing to write it must not stop the app.
 */
async function registerDesktopEntry(): Promise<void> {
  if (process.platform !== 'linux') return
  const appImage = process.env.APPIMAGE
  const command = appImage ? [appImage] : app.isPackaged ? [process.execPath] : [process.execPath, app.getAppPath()]
  try {
    const result = await ensureDesktopEntry({
      dataHome: process.env.XDG_DATA_HOME || join(homedir(), '.local', 'share'),
      dataDirs: parseDataDirs(process.env.XDG_DATA_DIRS),
      command,
      iconsDir: ICONS,
      hidden: !app.isPackaged,
      name: 'babidiboo',
      comment: 'Find and download movies, TV shows and music'
    })
    console.log(`[babidiboo] desktop entry: ${result}`)
  } catch (error) {
    console.error('[babidiboo] could not write the desktop entry', error)
  }
}

function showWindow(): void {
  if (!window || window.isDestroyed()) window = createWindow()
  window.show()
  window.focus()
}

function createTray(language: Parameters<typeof createMainTranslator>[0]): Tray {
  const t = createMainTranslator(language)
  // 16 px, plus the 32 px drawing for HiDPI panels: both are drawn pixel art, not a scaled-down 512.
  const icon = nativeImage.createFromPath(join(ICONS, '16x16.png'))
  icon.addRepresentation({ scaleFactor: 2, buffer: readFileSync(join(ICONS, '32x32.png')) })
  const next = new Tray(icon)
  next.setToolTip(t('tray.tooltip'))
  next.setContextMenu(
    Menu.buildFromTemplate([
      { label: t('tray.open'), click: showWindow },
      { type: 'separator' },
      {
        label: t('tray.quit'),
        click: () => {
          quitting = true
          app.quit()
        }
      }
    ])
  )
  next.on('click', showWindow)
  return next
}

async function start(): Promise<void> {
  // First, so every line after this one is also kept in the log folder, redacted (app/logFile.ts).
  const logs = app.getPath('logs')
  const redactor = createRedactor(homedir())
  teeConsole(createLogFile(logs), redactor)
  console.info(`[babidiboo] ${app.getVersion()} on ${process.platform} ${process.arch}${app.isPackaged ? '' : ' (dev)'}`)
  // Before any window exists, so the compositor finds the entry when the first one maps.
  await registerDesktopEntry()
  const userData = app.getPath('userData')
  const paths: AppPaths = {
    userData,
    seeding: join(userData, 'seeding'),
    bin: app.isPackaged ? join(process.resourcesPath, 'bin') : join(__dirname, '../../resources/bin')
  }
  const db = openDatabase(join(userData, 'babidiboo.sqlite'))
  migrate(db)

  const events = createEventBus()
  const store = createSecretStore(db, {
    available: () => safeStorage.isEncryptionAvailable(),
    encrypt: (plain) => safeStorage.encryptString(plain),
    decrypt: (data) => safeStorage.decryptString(Buffer.from(data))
  })
  // A secret the app reads or saves is hidden from the log from then on, before any request can carry it.
  const secrets: SecretStore = {
    ...store,
    get(name) {
      const value = store.get(name)
      if (value) redactor.hide(value)
      return value
    },
    set(name, value) {
      if (value) redactor.hide(value)
      store.set(name, value)
    }
  }
  const settings = createSettingsService({
    db,
    events,
    secrets,
    defaults: platformDefaults({ videos: app.getPath('videos'), music: app.getPath('music'), documents: app.getPath('documents') })
  })
  // Before the first outside request: every name the app and its helpers look up goes through private DNS.
  const dns = createPrivateDns({
    host: electronDnsHost,
    onUnreachable: () => events.emit('notes.push', { id: `dns-unreachable-${Date.now()}`, level: 'failed', key: 'common:dns.unreachable' }),
    log: (message, error) => console.warn(`[dns] ${message}`, error ?? '')
  })
  routeFetchThrough(dns)
  await routeChromiumThrough(dns)
  // AniList allows 30 requests a minute.
  const http = createPoliteClient({ transport: fetchTransport, minIntervalMs: { 'graphql.anilist.co': 2000 } })
  // The builds web address is for packaged builds only (dev runs, agent smoke runs: never).
  const webRefused = webDoorRefusal(app.isPackaged)
  const buildsRefused = buildsRefusal()
  if (buildsRefused) console.info(`[builds] builds service refused for this run, every route (${buildsRefused})`)
  else if (webRefused) console.info(`[builds] web address refused for this run (${webRefused})`)
  const services = createServices(
    { db, http, events, paths, settings, dns },
    { webRefused, buildsRefused, signupBrowser: createElectronSignupBrowser(() => window), checkDriver: createElectronDriver(() => window) }
  )

  const platform: Platform = {
    appInfo: () => ({
      name: app.getName(),
      version: app.getVersion(),
      platform: process.platform,
      arch: process.arch,
      packaged: app.isPackaged
    }),
    async pickFolder(title, defaultPath) {
      const options = { title, defaultPath, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
      const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options)
      return result.canceled ? null : (result.filePaths[0] ?? null)
    },
    async revealPath(path) {
      // A gone path is an error here: showItemInFolder reports nothing, and on Linux would xdg-open the parent instead.
      await access(path).catch((cause) => {
        throw new AppError('NOT_FOUND', 'The folder of this download is gone', { cause })
      })
      // Linux: FileManager1.ShowItems on D-Bus (Dolphin, Nautilus, Nemo…), through the desktop portal when one runs;
      // only when no file manager answers does the folder default app open the parent. Windows: Explorer. macOS: Finder.
      shell.showItemInFolder(path)
    },
    openExternal: (url) => shell.openExternal(url),
    async openLogFolder() {
      const failure = await shell.openPath(logs)
      if (failure) throw new AppError('INTERNAL', `The log folder could not be opened (${failure})`)
    },
    webRefused
  }

  // An AppError is an answer the screen shows (one line is enough); anything else is a bug, with its stack.
  const dispatch = createDispatch(createHandlers(services, platform), (error, method) => {
    if (isAppError(error)) console.warn(`[ipc] ${method} failed: ${describeError(error)}`)
    else console.error(`[ipc] ${method} failed`, error)
  })
  // Only the app's own page: windows showing a site's page have no way in, and get no events.
  ipcMain.handle(IPC_CALL, (event, message) => {
    if (event.sender !== window?.webContents) throw new Error('Refused')
    return dispatch(message)
  })
  events.subscribe((event, payload) => {
    const message: IpcEventMessage = { event, payload }
    if (window && !window.isDestroyed()) window.webContents.send(IPC_EVENT, message)
  })
  protocol.handle(
    IMAGE_SCHEME,
    createImageHandler({
      music: (path) => services.music.image(path),
      tmdb: createTmdbImageSource({ http, paths }),
      books: (path) => services.books.image(path)
    })
  )

  const loginItem = keepLoginItem({
    platform: process.platform,
    packaged: app.isPackaged,
    program: process.env.APPIMAGE || process.execPath,
    configHome: process.env.XDG_CONFIG_HOME || join(homedir(), '.config'),
    setLoginItemSettings: (item) => app.setLoginItemSettings(item),
    settings,
    events
  })
  // An update installed as the app quits can rename the AppImage; nothing of the new version runs before the next login.
  if (process.env.APPIMAGE) autoUpdater.on('appimage-filename-updated', (path) => loginItem.programMoved(path))
  services.downloads.start()
  services.lists.run()
  await services.torrent.start()
  services.updater.start()
  // Back at the window, or the computer woke up: a new version shows now (timers stand still while a computer sleeps).
  app.on('browser-window-focus', () => services.updater.nudge())
  powerMonitor.on('resume', () => services.updater.nudge())
  services.searchRecipe.start()
  services.musicFetch.keepToolsFresh()

  tray = createTray(settings.get().language)
  window = createWindow()

  app.on('before-quit', () => {
    quitting = true
    void services.torrent.stop()
    services.lists.close()
    services.signup.close()
    db.close()
  })
}

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', showWindow)
  // Keep running in the tray when the window is closed.
  app.on('window-all-closed', () => {})
  app.on('activate', showWindow)
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      console.error('[babidiboo] startup failed', error)
      dialog.showErrorBox('babidiboo could not start', String(error))
      app.exit(1)
    })
}

