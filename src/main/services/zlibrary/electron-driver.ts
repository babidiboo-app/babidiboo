// The real hidden window of a visitor's download. Only loaded inside the app (see ./index.ts).
import { BrowserWindow, session, type DownloadItem, type Event, type WebContents } from 'electron'
import { routeSession } from '../../http/electronDns'
import type { VisitorDriver, VisitorPage } from './visitor'

// In memory only (no "persist:"): nothing of a visit is kept once the app closes.
const PARTITION = 'babidiboo-zlibrary'

export function createElectronDriver(): VisitorDriver {
  const ses = session.fromPartition(PARTITION)
  // The session's own User-Agent, as in cloudflare/electron-driver.ts; pages are asked for in English,
  // the wording the daily limit is best known in.
  ses.setUserAgent(ses.getUserAgent(), 'en-US')
  ses.setPermissionRequestHandler((_contents, _permission, answer) => answer(false))
  ses.setPermissionCheckHandler(() => false)
  return {
    open(saveTo) {
      const win = new BrowserWindow({
        show: false,
        width: 900,
        height: 800,
        webPreferences: { session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false }
      })
      const contents = win.webContents
      contents.setAudioMuted(true)
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      let item: DownloadItem | null = null
      let state: 'running' | 'completed' | 'failed' = 'running'
      const onDownload = (event: Event, started: DownloadItem, from: WebContents): void => {
        if (from !== contents) return
        if (item) return event.preventDefault()
        item = started
        // Must happen before this handler returns, or Electron opens a save dialog.
        started.setSavePath(saveTo)
        started.on('updated', (_event, now) => {
          if (now === 'interrupted') state = 'failed'
        })
        started.once('done', (_event, end) => {
          state = end === 'completed' ? 'completed' : 'failed'
        })
      }
      ses.on('will-download', onDownload)
      return {
        async load(url) {
          // Behind the private-DNS proxy before its first request (http/electronDns.ts).
          await routeSession(ses)
          if (win.isDestroyed()) return
          try {
            await win.loadURL(url)
          } catch (error) {
            // The check page reloads itself and the file then replaces the page: Electron reports both as an aborted load.
            if (!(error instanceof Error && 'code' in error && error.code === 'ERR_ABORTED')) throw error
          }
        },
        async page() {
          if (win.isDestroyed() || contents.getURL() === '' || contents.isLoadingMainFrame()) return null
          return contents.executeJavaScript(
            `({
              title: document.title,
              text: (document.body?.innerText ?? '').slice(0, 5000),
              checking: /checking your browser/i.test(document.title) || document.querySelector('.spinner') !== null
            })`
          ) as Promise<VisitorPage>
        },
        download: () => item && { state, received: item.getReceivedBytes(), total: item.getTotalBytes() },
        close() {
          ses.off('will-download', onDownload)
          if (item && state === 'running') item.cancel()
          if (!win.isDestroyed()) win.destroy()
        }
      }
    }
  }
}
