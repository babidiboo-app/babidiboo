// The sign-up window's real page: a site's own page laid over the app's window. It gets no preload
// and no IPC, and its cookies are kept in memory only, apart from everything else in the app.
import { session, View, WebContentsView, type BrowserWindow, type Session, type WebContents } from 'electron'
import type { PageArea } from '@shared/types'
import { windowBounds } from '../../app/pageArea'
import { routeSession } from '../../http/electronDns'
import type { SignupBrowser } from '.'
import { createAnswerReader } from './answers'

const PARTITION = 'babidiboo-signup'
/** AllDebrid's pages are drawn for this width and would scroll sideways: they are shrunk a little instead. */
const WIDE_PAGES: Record<string, number> = { 'alldebrid.com': 1100 }
const SMALLEST_ZOOM = 0.75
const PERMISSIONS = new Set(['clipboard-sanitized-write', 'storage-access', 'top-level-storage-access'])
const ERR_ABORTED = -3

function createSession(): Session {
  const ses = session.fromPartition(PARTITION)
  ses.setPermissionRequestHandler((_contents, permission, answer) => answer(PERMISSIONS.has(permission)))
  ses.setPermissionCheckHandler((_contents, permission) => PERMISSIONS.has(permission))
  ses.on('will-download', (event) => event.preventDefault())
  return ses
}

export function createElectronSignupBrowser(appWindow: () => BrowserWindow | null): SignupBrowser {
  let ses: Session | null = null
  return {
    open({ area, fresh, allow, allowBlankPopup, onPage, onBlocked, wantsAnswer, onAnswer, onGone }) {
      const owner = appWindow()
      if (!owner) throw new Error('The app has no window to open a page in')
      const pages = (ses ??= createSession())
      const view = new WebContentsView({ webPreferences: { session: pages, sandbox: true, contextIsolation: true, nodeIntegration: false } })
      const contents = view.webContents
      // The page shows and hides itself in here; a check that needs the window hides the whole of it (cloudflare/electron-driver.ts).
      const holder = new View()
      const popups = new Set<BrowserWindow>()
      let closed = false
      let width = area.width
      // The page is only in the way until it has something to show.
      let shown = false
      let loading = true

      /** Keeps a page, and every popup it opens, on the addresses `allow` accepts. */
      function guard(target: WebContents): void {
        const check = (event: { preventDefault(): void; url: string }) => {
          const address = allow(event.url)
          if (address === event.url || address === new URL(event.url).href) return
          event.preventDefault()
          if (address) void target.loadURL(address).catch(() => {})
          else reportBlocked(event.url)
        }
        target.on('will-navigate', check)
        target.on('will-redirect', (event) => {
          if (event.isMainFrame) check(event)
        })
        // A page's "Leave this page?" must not hold the window.
        target.on('will-prevent-unload', (event) => event.preventDefault())
        target.setWindowOpenHandler(({ url }) => {
          if (url === 'about:blank' ? !allowBlankPopup() : !allow(url)) {
            reportBlocked(url)
            return { action: 'deny' }
          }
          return {
            action: 'allow',
            overrideBrowserWindowOptions: {
              parent: owner!,
              width: 900,
              height: 760,
              autoHideMenuBar: true,
              webPreferences: { session: pages, sandbox: true, contextIsolation: true, nodeIntegration: false }
            }
          }
        })
        target.on('did-create-window', (popup) => {
          popups.add(popup)
          popup.on('closed', () => popups.delete(popup))
          popup.removeMenu()
          // The title is the only address the user sees on a popup, so the page cannot choose it.
          popup.on('page-title-updated', (event) => event.preventDefault())
          popup.webContents.on('did-navigate', (_event, url) => popup.setTitle(URL.parse(url)?.host || 'babidiboo'))
          guard(popup.webContents)
        })
      }

      function reportBlocked(url: string): void {
        const host = URL.parse(url)?.host
        if (host) onBlocked(host)
      }

      function fit(): void {
        const wide = WIDE_PAGES[URL.parse(contents.getURL())?.hostname ?? '']
        contents.setZoomFactor(wide ? Math.max(SMALLEST_ZOOM, Math.min(1, width / wide)) : 1)
      }

      function place(next: PageArea): void {
        const bounds = windowBounds(owner!, next)
        width = bounds.width
        holder.setBounds(bounds)
        view.setBounds({ ...bounds, x: 0, y: 0 })
        if (contents.getURL()) fit()
      }

      function failed(url: string): void {
        loading = false
        shown = false
        view.setVisible(false)
        onPage({ url, status: 'failed' })
      }

      guard(contents)
      contents.on('did-start-navigation', (event) => {
        if (!event.isMainFrame || event.isSameDocument) return
        loading = true
        onPage({ url: contents.getURL(), status: 'loading' })
      })
      contents.on('did-navigate', (_event, url) => {
        fit()
        shown = true
        view.setVisible(true)
        onPage({ url, status: 'loading' })
      })
      contents.on('did-navigate-in-page', (_event, url, isMainFrame) => {
        if (isMainFrame) onPage({ url, status: loading ? 'loading' : 'ready' })
      })
      contents.on('did-fail-load', (_event, code, _description, url, isMainFrame) => {
        if (isMainFrame && code !== ERR_ABORTED) failed(url)
      })
      contents.on('render-process-gone', () => failed(contents.getURL()))
      contents.on('did-stop-loading', () => {
        if (!loading) return
        loading = false
        onPage({ url: contents.getURL(), status: shown ? 'ready' : 'failed' })
      })

      view.setBackgroundColor('#ffffff')
      view.setVisible(false)
      place(area)
      holder.addChildView(view)
      owner.contentView.addChildView(holder)
      const gone = () => onGone()
      owner.webContents.on('did-navigate', gone)
      owner.on('closed', gone)

      // Behind the private-DNS proxy before the first request (http/electronDns.ts).
      const ready = routeSession(pages).then(() => (fresh ? pages.clearStorageData() : undefined))
      return {
        load(url) {
          void ready
            .then(() => (closed ? undefined : contents.loadURL(url)))
            // did-fail-load tells the user; a page that redirects while loading also lands here.
            .catch(() => {})
        },
        place,
        listen: createAnswerReader(contents, wantsAnswer, onAnswer),
        close() {
          closed = true
          for (const popup of popups) popup.destroy()
          if (!owner.isDestroyed()) {
            owner.webContents.off('did-navigate', gone)
            owner.off('closed', gone)
            owner.contentView.removeChildView(holder)
          }
          if (!contents.isDestroyed()) contents.close()
        }
      }
    }
  }
}
