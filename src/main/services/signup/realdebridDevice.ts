// Real-Debrid's device flow for open-source apps (https://api.real-debrid.com, "Workflow for
// opensource apps"): the shared client id asks for a code, the user signs in and accepts on
// Real-Debrid's page, and the app gets a client id and secret of its own, bound to that user.
import type { PoliteClient } from '../../http/polite'
import { ApiFailure } from '../debrid/failure'
import { parseRealDebrid } from '../debrid/realdebrid'
import { requestToken, OAUTH_BASE } from '../debrid/realdebridToken'
import type { LinkSource } from './link'

/** The client id Real-Debrid publishes for open-source apps; there is nothing to register. */
const OPEN_SOURCE_CLIENT = 'X245A4XAIBGVM'

interface DeviceCode {
  device_code?: string
  user_code?: string
  interval?: number
  expires_in?: number
  verification_url?: string
  /** Not in the docs: the same page with the code already given. */
  direct_verification_url?: string
}

export function createRealDebridDevice(http: PoliteClient, now: () => number): LinkSource {
  async function get<T>(path: string, params: Record<string, string>, signal: AbortSignal): Promise<T | null> {
    const response = await http.request({ url: `${OAUTH_BASE}${path}?${new URLSearchParams(params)}`, headers: { accept: 'application/json' }, retryBusy: false, signal })
    if (response.status === 429 || response.status >= 500) throw new ApiFailure('busy', `Real-Debrid: HTTP ${response.status}`)
    return response.status === 200 ? parseRealDebrid<T>(response) : null
  }

  return async (signal) => {
    const asked = await get<DeviceCode>('/device/code', { client_id: OPEN_SOURCE_CLIENT, new_credentials: 'yes' }, signal)
    const device = asked?.device_code
    const page = asked?.direct_verification_url ?? asked?.verification_url
    if (!device || !asked?.expires_in || !page) throw new ApiFailure('refused', 'Real-Debrid gave no code')
    // Given once: kept, so a dropped token request is sent again with the same ones.
    let bound: { clientId: string; clientSecret: string } | null = null
    return {
      code: asked.direct_verification_url ? null : (asked.user_code ?? null),
      pageUrl: page,
      expiresAt: now() + asked.expires_in * 1000,
      everyMs: (asked.interval ?? 5) * 1000,
      async check(checkSignal) {
        if (!bound) {
          // Not accepted yet: 403, or 200 with empty fields.
          const given = await get<{ client_id?: string | null; client_secret?: string | null }>('/device/credentials', { client_id: OPEN_SOURCE_CLIENT, code: device }, checkSignal)
          if (!given?.client_id || !given.client_secret) return null
          bound = { clientId: given.client_id, clientSecret: given.client_secret }
        }
        return requestToken(http, { ...bound, code: device }, now, checkSignal)
      }
    }
  }
}
