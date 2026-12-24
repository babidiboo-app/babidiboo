// A Transport that goes out through a SOCKS5 proxy (no login). Used for the VPN guard's address-echo
// request (same road as the torrent's traffic), for the project's files over Tor (services/builds) and
// for Z-Library's onion address.
// The host name goes to the proxy as a name, never resolved here, so no DNS question leaves outside
// the proxy either. The proxy's own name, when it has one, is looked up with the app's private DNS
// (`lookup`); without one, only an IP address is accepted. Small on purpose: GET and POST only, HTTP/1.0
// (the server closes the connection when done, no chunked bodies to decode). A GET follows redirects
// like fetch's redirect: 'follow' (GitHub sends release downloads on to its file hosts), never from
// https down to plain http, and not at all when the request says redirect: 'manual'.
import { connect as tcpConnect, isIP, type Socket } from 'node:net'
import { connect as tlsConnect } from 'node:tls'
import type { HttpRequest, HttpResponse, Transport } from './polite'
import { connectLookup, type ResolvedAddress } from './privateDns'

const DEFAULT_TIMEOUT_MS = 15_000
/** Most redirects followed for one request (fetch allows 20; GitHub's release downloads take two). */
export const MAX_REDIRECTS = 5
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308])

/** Error code of a refusal by the proxy itself: the request was never sent, so any method may go again. */
export const SOCKS_REFUSED = 'ESOCKSREFUSED'

type Lookup = (hostname: string) => Promise<ResolvedAddress[]>

/** For proxies that must be given as an IP address (Tor on 127.0.0.1): a name is refused, never looked up. */
const ipOnly: Lookup = async (hostname) => {
  const family = isIP(hostname)
  if (family === 0) throw new Error(`the proxy address ${hostname} must be an IP address`)
  return [{ address: hostname, family: family as 4 | 6 }]
}

/** Opens a TCP tunnel to host:port through the proxy. Rejects on any refusal. */
function tunnel(proxy: { host: string; port: number }, lookup: Lookup, host: string, port: number, signal: AbortSignal): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = tcpConnect({ host: proxy.host, port: proxy.port, lookup: connectLookup(lookup) })
    const fail = (error: Error): void => {
      socket.destroy()
      reject(error)
    }
    signal.addEventListener('abort', () => fail(new Error('timed out')), { once: true })
    let step: 'method' | 'reply' = 'method'
    let buffered = Buffer.alloc(0)
    socket.on('error', fail)
    socket.on('close', () => fail(new Error('the proxy closed the connection')))
    socket.on('connect', () => socket.write(Buffer.from([5, 1, 0])))
    socket.on('data', function onData(chunk: Buffer) {
      buffered = Buffer.concat([buffered, chunk])
      if (step === 'method') {
        if (buffered.length < 2) return
        if (buffered[0] !== 5 || buffered[1] !== 0) return fail(new Error('the proxy needs a login or is not a SOCKS5 proxy'))
        buffered = buffered.subarray(2)
        step = 'reply'
        const name = Buffer.from(host)
        socket.write(Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), name, Buffer.from([port >> 8, port & 0xff])]))
      }
      if (step === 'reply') {
        if (buffered.length < 5) return
        // Reply: VER REP RSV ATYP then the bound address (length depends on ATYP) and a port.
        const atyp = buffered[3]
        const addressLength = atyp === 1 ? 4 : atyp === 4 ? 16 : atyp === 3 ? 1 + buffered[4]! : -1
        if (addressLength < 0) return fail(new Error('the proxy sent an answer that is not SOCKS5'))
        if (buffered.length < 4 + addressLength + 2) return
        if (buffered[1] !== 0)
          return fail(Object.assign(new Error(`the proxy refused the connection (code ${buffered[1]})`), { code: SOCKS_REFUSED }))
        socket.off('data', onData)
        socket.removeAllListeners('close')
        socket.removeListener('error', fail)
        socket.pause()
        // Anything after the reply belongs to the target: it cannot be, since we have not spoken yet.
        resolve(socket)
      }
    })
  })
}

/** Reads the whole answer of an HTTP/1.0 request: status, headers, body (up to the close). */
function parseResponse(raw: Buffer): HttpResponse {
  const end = raw.indexOf('\r\n\r\n')
  if (end < 0) throw new Error('the answer had no headers')
  const [statusLine = '', ...lines] = raw.subarray(0, end).toString('latin1').split('\r\n')
  const status = Number(/^HTTP\/\d(?:\.\d)? (\d{3})/.exec(statusLine)?.[1])
  if (!status) throw new Error('the answer was not HTTP')
  const headers: Record<string, string> = {}
  for (const line of lines) {
    const colon = line.indexOf(':')
    if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
  }
  return { status, headers, body: new Uint8Array(raw.subarray(end + 4)) }
}

/**
 * Resolves once the proxy (an IP address, "host:port") has opened a connection to the host and port
 * of `url`, then closes it without sending anything; rejects when it cannot within `timeoutMs`.
 */
export async function socksReach(address: string, url: string, timeoutMs: number): Promise<void> {
  const colon = address.lastIndexOf(':')
  const target = new URL(url)
  const port = target.port === '' ? (target.protocol === 'https:' ? 443 : 80) : Number(target.port)
  const socket = await tunnel({ host: address.slice(0, colon), port: Number(address.slice(colon + 1)) }, ipOnly, target.hostname, port, AbortSignal.timeout(timeoutMs))
  socket.destroy()
}

/** `address` is "host:port" of the proxy; `lookup` finds its address when it is a name (the app's private DNS). */
export function socksTransport(address: string, lookup: Lookup = ipOnly): Transport {
  const colon = address.lastIndexOf(':')
  const proxy = { host: address.slice(0, colon), port: Number(address.slice(colon + 1)) }
  /** One request to `url`, its answer as sent (a redirect included). */
  const once = async (url: URL, method: 'GET' | 'POST', request: HttpRequest, timeout: AbortSignal): Promise<HttpResponse> => {
    const secure = url.protocol === 'https:'
    if (!secure && url.protocol !== 'http:') throw new Error(`unsupported address ${url.href}`)
    request.signal?.throwIfAborted()
    const stop = request.signal ? AbortSignal.any([timeout, request.signal]) : timeout
    const port = url.port === '' ? (secure ? 443 : 80) : Number(url.port)
    const raw = await tunnel(proxy, lookup, url.hostname, port, stop)
    const stream: Socket = secure ? tlsConnect({ socket: raw, servername: url.hostname }) : raw
    return new Promise<HttpResponse>((resolve, reject) => {
      const parts: Buffer[] = []
      const finish = (error?: Error): void => {
        stream.destroy()
        if (error) return reject(error)
        try {
          resolve(parseResponse(Buffer.concat(parts)))
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      }
      stop.addEventListener('abort', () => finish(new Error(timeout.aborted ? 'timed out' : 'stopped')), { once: true })
      stream.on('data', (chunk: Buffer) => parts.push(chunk))
      stream.on('error', (e) => finish(e))
      stream.on('end', () => finish())
      const body = method === 'POST' ? Buffer.from(request.body ?? '') : null
      const headers = {
        host: url.host,
        'user-agent': '',
        connection: 'close',
        ...request.headers,
        ...(body && { 'content-length': String(body.length) })
      }
      const head = [`${method} ${url.pathname}${url.search} HTTP/1.0`, ...Object.entries(headers).map(([k, v]) => `${k}: ${v}`), '', '']
      stream.write(head.join('\r\n'))
      if (body?.length) stream.write(body)
      stream.resume()
    })
  }

  return async (request: HttpRequest) => {
    const method = request.method ?? 'GET'
    if (method !== 'GET' && method !== 'POST') throw new Error('only GET and POST go through the proxy here')
    // One deadline for the whole chain of redirects.
    const timeout = AbortSignal.timeout(request.timeoutMs ?? DEFAULT_TIMEOUT_MS)
    let url = new URL(request.url)
    for (let hops = 0; ; hops++) {
      const answer = await once(url, method, request, timeout)
      if (method === 'POST' || request.redirect === 'manual') return answer
      const location = answer.headers.location
      if (!REDIRECT_STATUSES.has(answer.status) || !location) return answer
      if (hops === MAX_REDIRECTS) throw new Error(`more than ${MAX_REDIRECTS} redirects from ${request.url}`)
      const next = new URL(location, url)
      if (url.protocol === 'https:' && next.protocol !== 'https:') throw new Error(`refused a redirect from https to ${next.protocol} (${next.host})`)
      url = next
    }
  }
}
