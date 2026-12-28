// Real-Debrid keys that came from its sign-in page: they last a while and are renewed with the
// credentials bound to the user. A key pasted by hand has none and never changes.
import type { PoliteClient } from '../../http/polite'
import type { DebridRenewal, SettingsService } from '../settings'
import { ApiFailure } from './failure'
import { parseRealDebrid } from './realdebrid'

export const OAUTH_BASE = 'https://api.real-debrid.com/oauth/v2'
/** Renewed this long before it ends, so a running download never meets an ended key. */
const RENEW_BEFORE_MS = 10 * 60_000

/** The key to send, and another one when the service refuses it (null = there is none). */
export interface KeySource {
  key(): Promise<string>
  renew(refused: string): Promise<string | null>
}

export const fixedKey = (key: string): KeySource => ({ key: async () => key, renew: async () => null })

/** One token request. `code` is the accepted device code the first time, then the refresh token. */
export async function requestToken(
  http: PoliteClient,
  grant: { clientId: string; clientSecret: string; code: string },
  now: () => number,
  signal?: AbortSignal
): Promise<{ key: string; renewal: DebridRenewal }> {
  const { clientId, clientSecret, code } = grant
  const response = await http.request({
    url: `${OAUTH_BASE}/token`,
    method: 'POST',
    headers: { accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, code, grant_type: 'http://oauth.net/grant_type/device/1.0' }).toString(),
    retryBusy: false,
    signal
  })
  if (response.status === 429 || response.status >= 500) throw new ApiFailure('busy', `Real-Debrid: HTTP ${response.status}`)
  const body = response.status === 200 ? parseRealDebrid<{ access_token?: string; refresh_token?: string; expires_in?: number }>(response) : null
  if (!body?.access_token || !body.expires_in) throw new ApiFailure('refused', `Real-Debrid gave no token (HTTP ${response.status})`)
  return {
    key: body.access_token,
    renewal: { clientId, clientSecret, refreshToken: body.refresh_token ?? code, expiresAt: now() + body.expires_in * 1000 }
  }
}

/** Hands out the stored Real-Debrid key, renewed when needed; simultaneous needs share one renewal. */
export function createKeyRenewer(http: PoliteClient, settings: SettingsService, now: () => number): (key: string) => KeySource {
  let running: { refreshToken: string; done: Promise<string> } | null = null

  function renewOnce(from: DebridRenewal): Promise<string> {
    if (running?.refreshToken === from.refreshToken) return running.done
    const done = (async () => {
      const next = await requestToken(http, { ...from, code: from.refreshToken }, now)
      // Disconnected or switched meanwhile: the new key must not bring the old account back.
      if (settings.debridRenewal()?.refreshToken === from.refreshToken) settings.setDebridKey(next.key, next.renewal)
      return next.key
    })()
    const mine = { refreshToken: from.refreshToken, done }
    running = mine
    const over = () => {
      if (running === mine) running = null
    }
    done.then(over, over)
    return done
  }

  return (key) => {
    const account = settings.debridRenewal()?.clientId
    if (!account) return fixedKey(key)
    let last = key
    /** What is stored now, unless it belongs to another account than the one this work started with. */
    const current = () => {
      const renewal = settings.debridRenewal()
      const kept = settings.secret('debridKey')
      return renewal?.clientId === account && kept ? { renewal, key: kept } : null
    }
    return {
      async key() {
        const stored = current()
        if (!stored) return last
        last = stored.key
        if (now() < stored.renewal.expiresAt - RENEW_BEFORE_MS) return last
        try {
          last = await renewOnce(stored.renewal)
        } catch (error) {
          if (now() < stored.renewal.expiresAt) return last
          throw error instanceof ApiFailure && error.kind === 'refused' ? new ApiFailure('badKey', error.message) : error
        }
        return last
      },
      async renew(refused) {
        const stored = current()
        if (!stored) return null
        if (stored.key !== refused) return (last = stored.key)
        try {
          return (last = await renewOnce(stored.renewal))
        } catch (error) {
          if (error instanceof ApiFailure && error.kind === 'refused') return null
          throw error
        }
      }
    }
  }
}
