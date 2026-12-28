// AllDebrid's PIN flow (https://docs.alldebrid.com, "PIN auth"): the page at user_url shows the code
// already filled in and the name of the app, and the user confirms it there.
import type { PoliteClient } from '../../http/polite'
import { readAllDebrid } from '../debrid/alldebrid'
import { ApiFailure } from '../debrid/failure'
import { API_BASE } from '../debrid/provider'
import type { LinkSource } from './link'

const POLL_MS = 5000

/** The page names the app from this. Only the request for a code takes it. */
const AGENT = 'babidiboo'

export function createAllDebridPin(http: PoliteClient, now: () => number): LinkSource {
  async function call<T>(path: string, signal: AbortSignal, form?: Record<string, string>): Promise<T> {
    const response = await http.request({
      url: `${API_BASE.alldebrid}${path}`,
      method: form ? 'POST' : 'GET',
      headers: { accept: 'application/json', ...(form && { 'content-type': 'application/x-www-form-urlencoded' }) },
      body: form && new URLSearchParams(form).toString(),
      retryBusy: false,
      signal
    })
    if (response.status === 429 || response.status >= 500) throw new ApiFailure('busy', `AllDebrid: HTTP ${response.status}`)
    return readAllDebrid<T>(response)
  }

  return async (signal) => {
    const asked = await call<{ pin?: string; check?: string; expires_in?: number; user_url?: string }>(`/v4.1/pin/get?agent=${AGENT}`, signal)
    const { pin, check, expires_in, user_url } = asked
    if (!pin || !check || !expires_in || !user_url) throw new ApiFailure('refused', 'AllDebrid gave no code')
    return {
      code: pin,
      pageUrl: user_url,
      expiresAt: now() + expires_in * 1000,
      everyMs: POLL_MS,
      async check(checkSignal) {
        const answer = await call<{ activated?: boolean; apikey?: string }>('/v4/pin/check', checkSignal, { pin, check })
        return answer.activated && answer.apikey ? { key: answer.apikey } : null
      }
    }
  }
}
