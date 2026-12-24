// The real window for the "I am human" check. Only loaded inside the app (see ./index.ts).
import { BrowserWindow, session } from 'electron'
import { routeSession } from '../../http/electronDns'
import type { BrowserDriver, BrowserWindowHandle } from '.'

// Its own cookie jar, so a site's check cookies never mix with anything else in the app.
const PARTITION = 'persist:babidiboo-human-check'

export function createElectronDriver(): BrowserDriver {
  const ses = session.fromPartition(PARTITION)
  // The session's own User-Agent, untouched. Dressing it up as plain Chrome (dropping the "Electron/x"
  // token) made Cloudflare refuse the check: it hands out a cookie it then rejects, even after a
  // person ticks the box. The cookie only works with the exact User-Agent that earned it, and the
  // searches send this same one (see indexers/sender.ts).
  const userAgent = ses.getUserAgent()
  return {
    open(): BrowserWindowHandle {
      const win = new BrowserWindow({
        show: false,
        width: 520,
        height: 680,
        autoHideMenuBar: true,
        title: 'babidiboo',
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      let closedByUser = false
      let closedByUs = false
      win.on('closed', () => {
        closedByUser = !closedByUs
      })
      return {
        async load(url) {
          try {
            // Behind the private-DNS proxy before its first request (http/electronDns.ts).
            await routeSession(ses)
            await win.loadURL(url)
          } catch (error) {
            // A check page redirects while it runs, which Electron reports as an aborted load.
            if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
          }
        },
        html: () => win.webContents.executeJavaScript('document.documentElement.outerHTML') as Promise<string>,
        async cookies(url) {
          const found = await ses.cookies.get({ url })
          return found.map((c) => ({ name: c.name, value: c.value, expires: c.expirationDate }))
        },
        userAgent: () => userAgent,
        show: () => win.show(),
        closedByUser: () => closedByUser,
        close() {
          closedByUs = true
          if (!win.isDestroyed()) win.destroy()
        }
      }
    }
  }
}
