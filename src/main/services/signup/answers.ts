// Reads chosen answers a site gives its own page, through the browser's network log. Nothing is added
// to the page or sent to the site, and what the page sends (a password, say) is left out of the log.
import type { WebContents } from 'electron'

interface NetworkEvent {
  requestId: string
  request?: { method: string; url: string }
}

/**
 * Bytes: a longer request body, so any form, is left out of the log. 0 would mean no limit, and so
 * would leaving it out: the password the page sends would then be in it.
 */
const LONGEST_REQUEST_BODY = 1

/** Returns the switch: the log is only open while it is on. `wants` picks by request, before any answer is read. */
export function createAnswerReader(contents: WebContents, wants: (method: string, url: string) => boolean, onAnswer: (body: string) => void): (on: boolean) => void {
  const log = contents.debugger
  const picked = new Set<string>()

  async function read(requestId: string): Promise<void> {
    try {
      const { body, base64Encoded } = (await log.sendCommand('Network.getResponseBody', { requestId })) as { body: string; base64Encoded: boolean }
      onAnswer(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body)
    } catch {
      console.warn("[signup] the site's answer could not be read")
    }
  }

  log.on('message', (_event, method: string, params: NetworkEvent) => {
    const { requestId, request } = params
    if (method === 'Network.requestWillBeSent' && request) {
      if (wants(request.method, request.url)) picked.add(requestId)
    } else if (method === 'Network.loadingFailed') picked.delete(requestId)
    else if (method === 'Network.loadingFinished' && picked.delete(requestId)) void read(requestId)
  })

  return (on) => {
    if (contents.isDestroyed() || on === log.isAttached()) return
    if (!on) {
      picked.clear()
      log.detach()
      return
    }
    try {
      log.attach('1.3')
    } catch {
      console.warn("[signup] the site's answers cannot be read")
      return
    }
    log.sendCommand('Network.enable', { maxPostDataSize: LONGEST_REQUEST_BODY }).catch(() => console.warn("[signup] the site's answers cannot be read"))
  }
}
