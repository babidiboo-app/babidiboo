// AllDebrid API v4 (https://docs.alldebrid.com), flow ported from rdt-client's AllDebridDebridClient
// (MIT): magnet/upload → magnet/status until Ready → magnet/files (tree with links) → link/unlock
// (following delayed links) → download. Auth is the Bearer header; there is nothing to select.
import type { HttpResponse, PoliteClient } from '../../http/polite'
import { abortError, ApiFailure, type FailureKind } from './failure'
import { API_BASE, isoDay, type Account, type Added, type DebridProvider, type ReadyFile, type RemoteStatus, type Unrestricted } from './provider'

interface AdError {
  code?: string
  message?: string
}

interface AdEnvelope<T> {
  status?: string
  data?: T
  error?: AdError
}

interface AdNode {
  n: string
  s?: number
  l?: string
  e?: AdNode[]
}

interface AdMagnet {
  id: number | string
  statusCode?: number
  size?: number
  downloaded?: number
  error?: AdError
}

/** link/delayed is polled every few seconds; this many polls is well over ten minutes. */
const MAX_DELAYED_POLLS = 150

const KINDS: Record<string, FailureKind> = {
  AUTH_MISSING_APIKEY: 'badKey',
  AUTH_BAD_APIKEY: 'badKey',
  AUTH_BLOCKED: 'refused',
  AUTH_USER_BANNED: 'refused',
  MAGNET_MUST_BE_PREMIUM: 'subscription',
  MUST_BE_PREMIUM: 'subscription',
  FREE_TRIAL_LIMIT_REACHED: 'subscription',
  MAGNET_INVALID_URI: 'noSource',
  MAGNET_INVALID_FILE: 'noSource',
  MAGNET_NO_URI: 'noSource',
  LINK_DOWN: 'noSource',
  LINK_HOST_NOT_SUPPORTED: 'noSource',
  LINK_NOT_SUPPORTED: 'noSource',
  MAGNET_INVALID_ID: 'notFound',
  DELAYED_INVALID_ID: 'notFound',
  PIN_EXPIRED: 'notFound',
  PIN_INVALID: 'notFound',
  PIN_ALREADY_AUTHED: 'notFound',
  MAGNET_TOO_MANY_ACTIVE: 'busy',
  LINK_TOO_MANY_DOWNLOADS: 'busy',
  LINK_HOST_FULL: 'busy',
  LINK_HOST_UNAVAILABLE: 'busy',
  LINK_TEMPORARY_UNAVAILABLE: 'busy'
}

export function allDebridFailure(error: AdError | undefined, status: number): ApiFailure {
  const code = error?.code ?? `HTTP ${status}`
  const text = `AllDebrid: ${error?.message ?? code}`
  const kind = KINDS[code]
  if (kind) return new ApiFailure(kind, text)
  // rdt-client treats these texts as "wait and retry".
  if (/slow_down|rate limit/i.test(`${code} ${error?.message ?? ''}`)) return new ApiFailure('busy', text)
  if (status === 401) return new ApiFailure('badKey', text)
  return new ApiFailure('refused', text)
}

/** The data of an answer; throws the failure it describes. */
export function readAllDebrid<T>(response: HttpResponse): T {
  let envelope: AdEnvelope<T> | null = null
  try {
    envelope = JSON.parse(new TextDecoder().decode(response.body)) as AdEnvelope<T>
  } catch {
    // Not JSON: the docs say that counts as a failed request.
  }
  if (envelope?.status === 'error') throw allDebridFailure(envelope.error, response.status)
  if (response.status < 200 || response.status >= 300 || envelope?.status !== 'success' || envelope.data === undefined)
    throw allDebridFailure(undefined, response.status)
  return envelope.data
}

/** Status codes 5–15 of magnet/status: what each means for the user. */
function magnetFailure(code: number): ApiFailure {
  // 7: not downloaded in 20 min, 10: more than 72 h, 14: tracker error, 15: no peer.
  if (code === 7 || code === 10 || code === 14 || code === 15) return new ApiFailure('noSource', `AllDebrid gave up on this torrent (status ${code})`)
  return new ApiFailure('refused', `AllDebrid failed on this torrent (status ${code})`)
}

function flatten(nodes: AdNode[], parent: string, out: { path: string; bytes: number; link: string }[]): void {
  for (const node of nodes) {
    const path = parent ? `${parent}/${node.n}` : node.n
    if (node.e) flatten(node.e, path, out)
    else if (node.l) out.push({ path, bytes: node.s ?? 0, link: node.l })
  }
}

function multipart(boundary: string, field: string, name: string, bytes: Uint8Array): Uint8Array {
  const head = new TextEncoder().encode(
    `--${boundary}\r\nContent-Disposition: form-data; name="${field}"; filename="${name.replace(/["\r\n]/g, '_')}"\r\nContent-Type: application/x-bittorrent\r\n\r\n`
  )
  const tail = new TextEncoder().encode(`\r\n--${boundary}--\r\n`)
  const out = new Uint8Array(head.length + bytes.length + tail.length)
  out.set(head, 0)
  out.set(bytes, head.length)
  out.set(tail, head.length + bytes.length)
  return out
}

export function createAllDebrid(http: PoliteClient, apiKey: string, options: { sleep: (ms: number) => Promise<void>; delayedPollMs: number; signal?: AbortSignal }): DebridProvider {
  const auth = { authorization: `Bearer ${apiKey}` }
  const form = { 'content-type': 'application/x-www-form-urlencoded' }

  async function call<T>(path: string, init: { method?: 'GET' | 'POST'; headers?: Record<string, string>; body?: string | Uint8Array } = {}): Promise<T> {
    const response = await http.request({
      url: `${API_BASE.alldebrid}${path}`,
      method: init.method ?? 'GET',
      headers: { accept: 'application/json', ...auth, ...init.headers },
      body: init.body,
      // Every AllDebrid call is safe to send twice: uploading the same magnet or .torrent again
      // gives back the same torrent, and the rest only reads, unlocks a link or deletes.
      idempotent: true
    })
    return readAllDebrid<T>(response)
  }

  const post = <T>(path: string, params: URLSearchParams) => call<T>(path, { method: 'POST', headers: form, body: params.toString() })

  function uploaded(entry: (AdMagnet & { ready?: boolean }) | undefined): Added {
    if (!entry) throw new ApiFailure('refused', 'AllDebrid did not answer the upload')
    if (entry.error) throw allDebridFailure(entry.error, 200)
    return { remoteId: String(entry.id), ready: entry.ready === true }
  }

  return {
    id: 'alldebrid',
    async account(): Promise<Account> {
      const { user } = await call<{ user: { username: string; isPremium: boolean; premiumUntil: number | string } }>('/v4/user')
      const until = Number(user.premiumUntil)
      return {
        username: user.username,
        premium: user.isPremium === true,
        premiumUntil: until > 0 ? isoDay(new Date(until * 1000)) : null
      }
    },
    async addMagnet(magnet) {
      const data = await post<{ magnets: (AdMagnet & { ready?: boolean })[] }>('/v4/magnet/upload', new URLSearchParams({ 'magnets[]': magnet }))
      return uploaded(data.magnets[0])
    },
    async addTorrentFile(bytes, name) {
      const boundary = `babidiboo-${Math.random().toString(36).slice(2)}`
      const data = await call<{ files: (AdMagnet & { ready?: boolean })[] }>('/v4/magnet/upload/file', {
        method: 'POST',
        headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
        body: multipart(boundary, 'files[]', name, bytes)
      })
      return uploaded(data.files[0])
    },
    async status(remoteId): Promise<RemoteStatus> {
      const data = await post<{ magnets: AdMagnet | AdMagnet[] }>('/v4.1/magnet/status', new URLSearchParams({ id: remoteId }))
      const magnet = Array.isArray(data.magnets) ? data.magnets[0] : data.magnets
      if (!magnet) throw new ApiFailure('notFound', 'AllDebrid no longer lists this torrent')
      const code = magnet.statusCode ?? 0
      if (code >= 5) throw magnetFailure(code)
      if (code < 4) {
        const progress = code >= 2 ? 0.99 : magnet.size && magnet.size > 0 ? Math.min(1, (magnet.downloaded ?? 0) / magnet.size) : 0
        return { state: 'working', progress, idle: code === 0 || (code === 1 && !(magnet.downloaded ?? 0)) }
      }
      const listing = await post<{ magnets: { id: number | string; files?: AdNode[]; error?: AdError }[] }>('/v4/magnet/files', new URLSearchParams({ 'id[]': remoteId }))
      const entry = listing.magnets[0]
      if (!entry || entry.error) throw allDebridFailure(entry?.error ?? { code: 'MAGNET_INVALID_ID' }, 200)
      const flat: { path: string; bytes: number; link: string }[] = []
      flatten(entry.files ?? [], '', flat)
      return { state: 'ready', files: flat.map((f, index): ReadyFile => ({ index, path: f.path, bytes: f.bytes, key: String(index), link: f.link })) }
    },
    async select() {},
    async unrestrict(link): Promise<Unrestricted> {
      const data = await post<{ link?: string; filesize?: number; delayed?: number }>('/v4/link/unlock', new URLSearchParams({ link }))
      const size = data.filesize && data.filesize > 0 ? data.filesize : null
      if (data.delayed !== undefined) {
        // The link takes time to generate: ask every few seconds until it is there (docs: link/delayed).
        for (let attempt = 0; attempt < MAX_DELAYED_POLLS; attempt++) {
          if (options.signal?.aborted) throw abortError(options.signal)
          const state = await post<{ status: number; link?: string }>('/v4/link/delayed', new URLSearchParams({ id: String(data.delayed) }))
          if (state.status === 2 && state.link) return { url: state.link, bytes: size }
          if (state.status === 3) throw new ApiFailure('noSource', 'AllDebrid could not generate the download link')
          await options.sleep(options.delayedPollMs)
        }
        throw new ApiFailure('noSource', 'AllDebrid took too long to generate the download link')
      }
      if (!data.link) throw new ApiFailure('noSource', 'AllDebrid gave no download link')
      return { url: data.link, bytes: size }
    },
    async remove(remoteId) {
      try {
        await post('/v4/magnet/delete', new URLSearchParams({ id: remoteId }))
      } catch (error) {
        if (!(error instanceof ApiFailure && error.kind === 'notFound')) throw error
      }
    },
    async accountSize() {
      const data = await call<{ magnets: unknown[] | Record<string, unknown> }>('/v4.1/magnet/status', { method: 'POST', headers: form, body: '' })
      return Array.isArray(data.magnets) ? data.magnets.length : Object.keys(data.magnets ?? {}).length
    }
  }
}
