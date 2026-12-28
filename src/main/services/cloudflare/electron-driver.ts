// The real pages for the "I am human" check. Only loaded inside the app (see ./index.ts).
//
// The automatic pass runs in a window that is never shown: a page in a hidden view of the app's
// window counts as hidden and its animation frames stop, which a check can notice. When a person is
// needed, the site is opened again in a page laid over the app's window, inside the box the app
// draws for it (renderer: components/CheckDialog). A window's page cannot be moved there, hence the
// second load; both share one cookie jar.
import { BrowserWindow, session, WebContentsView, type Session, type View } from 'electron'
import { AppError } from '@shared/errors'
import { windowBounds } from '../../app/pageArea'
import { routeSession } from '../../http/electronDns'
import type { BrowserDriver, BrowserWindowHandle, CheckScreen } from '.'

// Its own cookie jar, so a site's check cookies never mix with anything else in the app.
const PARTITION = 'persist:babidiboo-human-check'
const ERR_ABORTED = -3
const MARKUP = 'document.documentElement.outerHTML'

interface CheckView extends CheckScreen {
  html(): Promise<string | null>
  dismissed(): boolean
  close(): void
}

/** The site's page over the app's window; out of sight until the app says where it goes. */
function openView(owner: BrowserWindow, ses: Session, url: string): CheckView {
  const view = new WebContentsView({ webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false } })
  const contents = view.webContents
  let dismissed = false
  let failed = false
  let placed = false

  // Another page over the window (the sign-up window's) would cover the box: it waits out of sight.
  const covered: View[] = owner.contentView.children.filter((other) => other.getVisible())
  for (const other of covered) other.setVisible(false)

  const dismiss = () => {
    dismissed = true
    view.setVisible(false)
  }
  contents.setWindowOpenHandler(() => ({ action: 'deny' }))
  contents.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== ERR_ABORTED) failed = true
  })
  contents.on('render-process-gone', () => {
    failed = true
  })
  // While the page has the keyboard, the app's window does not hear Escape.
  contents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.key !== 'Escape') return
    event.preventDefault()
    dismiss()
  })
  // The app's page was reloaded or its window is gone, and the box with it.
  owner.webContents.on('did-navigate', dismiss)
  owner.on('closed', dismiss)

  view.setBackgroundColor('#ffffff')
  view.setVisible(false)
  owner.contentView.addChildView(view)
  // did-fail-load tells; a check page that redirects while it runs also lands here.
  void contents.loadURL(url).catch(() => {})

  const calm = () => owner.flashFrame(false)
  if (owner.isMinimized()) owner.restore()
  else if (!owner.isVisible()) owner.show()
  else if (!owner.isFocused()) {
    owner.flashFrame(true)
    owner.once('focus', calm)
  }

  return {
    async html() {
      if (failed) throw new AppError('NETWORK', 'The check page could not be opened')
      if (!contents.getURL() || contents.isLoadingMainFrame()) return null
      return (await contents.executeJavaScript(MARKUP)) as string
    },
    place(area) {
      if (dismissed) return
      view.setBounds(windowBounds(owner, area))
      if (placed) return
      placed = true
      view.setVisible(true)
      // So Tab and Space reach the box to tick; never takes the keyboard from another program.
      if (owner.isFocused()) contents.focus()
    },
    dismiss,
    dismissed: () => dismissed,
    close() {
      if (!owner.isDestroyed()) {
        owner.off('closed', dismiss)
        owner.off('focus', calm)
        owner.webContents.off('did-navigate', dismiss)
        const hadKeyboard = contents.isFocused()
        owner.contentView.removeChildView(view)
        for (const other of covered) other.setVisible(true)
        if (hadKeyboard) owner.webContents.focus()
      }
      if (!contents.isDestroyed()) contents.close()
    }
  }
}

export function createElectronDriver(appWindow: () => BrowserWindow | null): BrowserDriver {
  const ses = session.fromPartition(PARTITION)
  // The session's own User-Agent, untouched. Dressing it up as plain Chrome (dropping the "Electron/x"
  // token) made Cloudflare refuse the check: it hands out a cookie it then rejects, even after a
  // person ticks the box. The cookie only works with the exact User-Agent that earned it, and the
  // searches send this same one (see indexers/sender.ts).
  const userAgent = ses.getUserAgent()
  return {
    open(): BrowserWindowHandle {
      const hidden = new BrowserWindow({
        show: false,
        width: 520,
        height: 680,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      hidden.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
      let address = ''
      let view: CheckView | null = null
      let nowhere = false
      return {
        async load(url) {
          address = url
          try {
            // Behind the private-DNS proxy before its first request (http/electronDns.ts).
            await routeSession(ses)
            await hidden.loadURL(url)
          } catch (error) {
            // A check page redirects while it runs, which Electron reports as an aborted load.
            if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
          }
        },
        html: () => (view ? view.html() : (hidden.webContents.executeJavaScript(MARKUP) as Promise<string>)),
        async cookies(url) {
          const found = await ses.cookies.get({ url })
          return found.map((c) => ({ name: c.name, value: c.value, expires: c.expirationDate }))
        },
        userAgent: () => userAgent,
        show() {
          const owner = appWindow()
          if (owner && !owner.isDestroyed()) view = openView(owner, ses, address)
          else nowhere = true
          hidden.destroy()
        },
        place: (area) => view?.place(area),
        dismiss: () => view?.dismiss(),
        closedByUser: () => nowhere || (view?.dismissed() ?? false),
        close() {
          view?.close()
          if (!hidden.isDestroyed()) hidden.destroy()
        }
      }
    }
  }
}
