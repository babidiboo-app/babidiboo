// Real-Debrid REST API 1.0 (https://api.real-debrid.com), flow ported from rdt-client's
// RealDebridDebridClient (MIT): addMagnet/addTorrent → wait for files → selectFiles → poll
// torrents/info until downloaded → unrestrict each link → download.
import type { HttpResponse, PoliteClient } from '../../http/polite'
import { ApiFailure } from './failure'
import type { KeySource } from './realdebridToken'
import { API_BASE, isoDay, type Account, type Added, type DebridProvider, type ReadyFile, type RemoteFile, type RemoteStatus, type Unrestricted } from './provider'

interface RdError {
  error?: string
  error_code?: number
}

interface RdUser {
  username?: string
  type?: string
  expiration?: string
}

interface RdInfo {
  id: string
  status: string
  progress?: number
  files?: { id: number; path: string; bytes: number; selected: number }[]
  links?: string[]
}

interface RdUnrestricted {
  download?: string
  filesize?: number
}

/** The JSON of an answer; null when it is empty or not JSON. */
export function parseRealDebrid<T>(response: HttpResponse): T | null {
  if (response.body.length === 0) return null
  try {
    return JSON.parse(new TextDecoder().decode(response.body)) as T
  } catch {
    return null
  }
}

/** Turns a non-2xx answer into an ApiFailure. Codes are the "list of numeric error codes" in the docs. */
export function realDebridFailure(response: HttpResponse): ApiFailure {
  const body = parseRealDebrid<RdError>(response)
  const code = body?.error_code
  const text = `Real-Debrid: ${body?.error ?? `HTTP ${response.status}`}`
  if (response.status === 401 || code === 8) return new ApiFailure('badKey', text)
  switch (code) {
    case 9:
      return new ApiFailure('subscription', text)
    case 5:
    case 21:
    case 34:
      return new ApiFailure('busy', text)
    case 7:
      return new ApiFailure('notFound', text)
    case 24:
    case 30:
      return new ApiFailure('noSource', text)
  }
  if (code === undefined && response.status === 403) return new ApiFailure('subscription', text)
  if (response.status === 404) return new ApiFailure('notFound', text)
  return new ApiFailure('refused', text)
}

const WORKING = new Set(['magnet_conversion', 'queued', 'downloading', 'compressing', 'uploading'])

export function createRealDebrid(http: PoliteClient, keys: KeySource): DebridProvider {
  const form = { 'content-type': 'application/x-www-form-urlencoded' }
  const url = (path: string) => `${API_BASE.realdebrid}${path}`

  async function call(path: string, init: { method?: 'GET' | 'POST' | 'PUT' | 'DELETE'; headers?: Record<string, string>; body?: string | Uint8Array } = {}): Promise<HttpResponse> {
    const send = (key: string) =>
      http.request({ url: url(path), method: init.method ?? 'GET', headers: { accept: 'application/json', authorization: `Bearer ${key}`, ...init.headers }, body: init.body })
    const refused = (response: HttpResponse) => (response.status < 200 || response.status >= 300 ? realDebridFailure(response) : null)
    const key = await keys.key()
    let response = await send(key)
    let failure = refused(response)
    if (failure?.kind === 'badKey') {
      const renewed = await keys.renew(key)
      if (renewed !== null) {
        response = await send(renewed)
        failure = refused(response)
      }
    }
    if (failure) throw failure
    return response
  }

  async function added(response: HttpResponse): Promise<Added> {
    const body = parseRealDebrid<{ id?: string }>(response)
    if (!body?.id) throw new ApiFailure('refused', 'Real-Debrid did not return a torrent id')
    return { remoteId: body.id, ready: false }
  }

  function files(info: RdInfo): RemoteFile[] {
    return (info.files ?? []).map((f, index) => ({ index, path: f.path.replace(/^\/+/, ''), bytes: f.bytes, key: String(f.id) }))
  }

  return {
    id: 'realdebrid',
    async account(): Promise<Account> {
      const user = parseRealDebrid<RdUser>(await call('/user'))
      if (!user?.username) throw new ApiFailure('badKey', 'Real-Debrid did not describe the account')
      const until = user.expiration ? new Date(user.expiration) : null
      const valid = until !== null && !Number.isNaN(until.getTime())
      return {
        username: user.username,
        premium: user.type === 'premium' && valid && until.getTime() > Date.now(),
        premiumUntil: valid ? isoDay(until) : null
      }
    },
    async addMagnet(magnet) {
      return added(await call('/torrents/addMagnet', { method: 'POST', headers: form, body: new URLSearchParams({ magnet }).toString() }))
    },
    async addTorrentFile(bytes) {
      return added(await call('/torrents/addTorrent', { method: 'PUT', headers: { 'content-type': 'application/x-bittorrent' }, body: bytes }))
    },
    async status(remoteId): Promise<RemoteStatus> {
      const info = parseRealDebrid<RdInfo>(await call(`/torrents/info/${encodeURIComponent(remoteId)}`))
      if (!info) throw new ApiFailure('refused', 'Real-Debrid sent an unreadable torrent description')
      const progress = Math.min(1, Math.max(0, (info.progress ?? 0) / 100))
      switch (info.status) {
        case 'waiting_files_selection':
          return { state: 'choose', files: files(info) }
        case 'downloaded': {
          const all = files(info)
          const picked = (info.files ?? []).flatMap((f, i) => (f.selected === 1 ? [all[i]!] : []))
          const links = info.links ?? []
          if (links.length !== picked.length)
            throw new ApiFailure('noSource', `Real-Debrid packed ${picked.length} files into ${links.length} links`)
          return { state: 'ready', files: picked.map((file, i): ReadyFile => ({ ...file, link: links[i]! })) }
        }
        case 'magnet_error':
        case 'dead':
          throw new ApiFailure('noSource', `Real-Debrid cannot fetch this torrent (${info.status})`)
        case 'error':
        case 'virus':
          throw new ApiFailure('refused', `Real-Debrid failed on this torrent (${info.status})`)
        default:
          if (!WORKING.has(info.status)) throw new ApiFailure('refused', `Real-Debrid gave an unknown torrent status: ${info.status}`)
          return { state: 'working', progress, idle: info.status === 'magnet_conversion' || (info.status === 'downloading' && progress === 0) }
      }
    },
    async select(remoteId, chosen) {
      await call(`/torrents/selectFiles/${encodeURIComponent(remoteId)}`, {
        method: 'POST',
        headers: form,
        body: new URLSearchParams({ files: chosen.map((f) => f.key).join(',') }).toString()
      })
    },
    async unrestrict(link): Promise<Unrestricted> {
      const result = parseRealDebrid<RdUnrestricted>(await call('/unrestrict/link', { method: 'POST', headers: form, body: new URLSearchParams({ link }).toString() }))
      if (!result?.download) throw new ApiFailure('noSource', 'Real-Debrid gave no download link')
      return { url: result.download, bytes: result.filesize && result.filesize > 0 ? result.filesize : null }
    },
    async remove(remoteId) {
      try {
        await call(`/torrents/delete/${encodeURIComponent(remoteId)}`, { method: 'DELETE' })
      } catch (error) {
        if (!(error instanceof ApiFailure && error.kind === 'notFound')) throw error
      }
    },
    async accountSize() {
      const response = await call('/torrents?limit=1')
      return Number(response.headers['x-total-count'] ?? 0) || 0
    }
  }
}
