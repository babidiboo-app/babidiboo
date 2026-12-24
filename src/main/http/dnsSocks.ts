// A SOCKS5 proxy on 127.0.0.1 that looks names up with the app's private DNS and connects straight
// out. Nothing leaves through a proxy: the connection is the client's own, only the lookup changes.
// RFC 1928 (SOCKS5, CONNECT only) and RFC 1929 (username/password). Two kinds:
// - startDnsSocks, for helper programs that have no DNS setting of their own (yt-dlp): they hand
//   it the site's name (socks5h://). A random login keeps other programs on this computer out.
// - startChromiumSocks, for Chromium (electronDns.ts): its SOCKS5 has no login at all, so this
//   one takes anyone on this computer. That gives a local program nothing it could not do itself:
//   the proxy only connects where it is told, from this computer, after a lookup the program could
//   send to the same public DoH servers. A web page cannot speak SOCKS to it (an HTTP request
//   fails the very first byte, the SOCKS version).
import { randomBytes } from 'node:crypto'
import { connect, createServer, isIP, type Server, type Socket } from 'node:net'
import type { ResolvedAddress } from './privateDns'

export interface DnsSocks {
  /** startDnsSocks: socks5h://user:password@127.0.0.1:port, for yt-dlp's --proxy. startChromiumSocks: socks5://127.0.0.1:port, a Chromium proxy rule. */
  url: string
  close(): Promise<void>
}

type Lookup = (hostname: string) => Promise<ResolvedAddress[]>

interface Login {
  user: Buffer
  password: Buffer
}

/** SOCKS5 reply codes (RFC 1928 §6). */
const REPLY = { ok: 0, failure: 1, networkUnreachable: 3, hostUnreachable: 4, refused: 5, commandNotSupported: 7, addressNotSupported: 8 } as const

/** How long a client may take to finish the handshake. */
const HANDSHAKE_MS = 30_000

function replyCode(error: NodeJS.ErrnoException): number {
  switch (error.code) {
    case 'ECONNREFUSED':
      return REPLY.refused
    case 'ENETUNREACH':
      return REPLY.networkUnreachable
    case 'ENOTFOUND':
    case 'EPRIVATEDNS':
    case 'EHOSTUNREACH':
    case 'ETIMEDOUT':
      return REPLY.hostUnreachable
    default:
      return REPLY.failure
  }
}

const reply = (code: number): Buffer => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0])

/** Reads exactly what the handshake needs from a socket, one step at a time. */
function reader(socket: Socket) {
  let buffered = Buffer.alloc(0)
  let waiting: { size: number; resolve(data: Buffer): void; reject(error: Error): void } | null = null
  const settle = (): void => {
    if (!waiting || buffered.length < waiting.size) return
    const { size, resolve } = waiting
    waiting = null
    const data = buffered.subarray(0, size)
    buffered = buffered.subarray(size)
    resolve(data)
  }
  const onData = (chunk: Buffer): void => {
    buffered = Buffer.concat([buffered, chunk])
    settle()
  }
  const onEnd = (): void => waiting?.reject(new Error('the client left during the handshake'))
  socket.on('data', onData)
  socket.on('end', onEnd)
  socket.on('close', onEnd)
  return {
    take(size: number): Promise<Buffer> {
      const { promise, resolve, reject } = Promise.withResolvers<Buffer>()
      waiting = { size, resolve, reject }
      settle()
      return promise
    },
    /** Stops reading for the handshake; returns what the client already sent past it. */
    release(): Buffer {
      socket.off('data', onData)
      socket.off('end', onEnd)
      socket.off('close', onEnd)
      return buffered
    }
  }
}

async function handle(client: Socket, login: Login | null, lookup: Lookup): Promise<void> {
  const read = reader(client)
  const timer = setTimeout(() => client.destroy(), HANDSHAKE_MS)
  try {
    const [version, count] = await read.take(2)
    const methods = await read.take(count!)
    // Method 2 is username/password, method 0 no login.
    const method = login ? 2 : 0
    if (version !== 5 || !methods.includes(method)) {
      client.end(Buffer.from([5, 0xff]))
      return
    }
    client.write(Buffer.from([5, method]))
    if (login) {
      const [, userLength] = await read.take(2)
      const givenUser = await read.take(userLength!)
      const [passwordLength] = await read.take(1)
      const givenPassword = await read.take(passwordLength!)
      if (!givenUser.equals(login.user) || !givenPassword.equals(login.password)) {
        client.end(Buffer.from([1, 1]))
        return
      }
      client.write(Buffer.from([1, 0]))
    }

    const [, command, , type] = await read.take(4)
    let host: string
    if (type === 1) host = [...(await read.take(4))].join('.')
    else if (type === 4) host = ((await read.take(16)).toString('hex').match(/.{4}/g) ?? []).join(':')
    else if (type === 3) host = (await read.take((await read.take(1))[0]!)).toString('latin1')
    else {
      client.end(reply(REPLY.addressNotSupported))
      return
    }
    const port = (await read.take(2)).readUInt16BE(0)
    if (command !== 1) {
      client.end(reply(REPLY.commandNotSupported))
      return
    }
    clearTimeout(timer)
    // An IP address goes as it is; a name is looked up by the app, never the system, and the
    // connection goes to the address it found.
    let address = host
    if (!isIP(host)) {
      try {
        const found = await lookup(host)
        address = (found.find((a) => a.family === 4) ?? found[0])?.address ?? ''
        if (!address) throw Object.assign(new Error(`no address for ${host}`), { code: 'ENOTFOUND' })
      } catch (error) {
        client.end(reply(replyCode(error as NodeJS.ErrnoException)))
        return
      }
    }
    const upstream = connect({ host: address, port })
    upstream.once('error', (error: NodeJS.ErrnoException) => {
      if (!client.destroyed) client.end(reply(replyCode(error)))
    })
    upstream.once('connect', () => {
      upstream.removeAllListeners('error')
      const early = read.release()
      client.write(reply(REPLY.ok))
      if (early.length > 0) upstream.write(early)
      client.pipe(upstream)
      upstream.pipe(client)
      const close = (): void => {
        client.destroy()
        upstream.destroy()
      }
      client.on('error', close)
      upstream.on('error', close)
      client.on('close', close)
      upstream.on('close', close)
    })
  } catch {
    client.destroy()
  } finally {
    clearTimeout(timer)
  }
}

/** Starts a proxy on a free port of 127.0.0.1; returns its port. */
async function listen(login: Login | null, lookup: Lookup): Promise<{ port: number; close(): Promise<void> }> {
  const server: Server = createServer((client) => {
    client.on('error', () => client.destroy())
    void handle(client, login, lookup)
  })
  const { promise, resolve, reject } = Promise.withResolvers<void>()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => resolve())
  await promise
  const address = server.address()
  if (address === null || typeof address === 'string') throw new Error('the local DNS proxy has no port')
  // Nothing waits on it: quitting the app must not hang on an idle proxy.
  server.unref()
  return {
    port: address.port,
    close: () => {
      const closed = Promise.withResolvers<void>()
      server.close(() => closed.resolve())
      return closed.promise
    }
  }
}

/** The proxy for helper programs, behind a random login. */
export async function startDnsSocks(lookup: Lookup): Promise<DnsSocks> {
  const user = randomBytes(12).toString('hex')
  const password = randomBytes(24).toString('hex')
  const { port, close } = await listen({ user: Buffer.from(user), password: Buffer.from(password) }, lookup)
  return { url: `socks5h://${user}:${password}@127.0.0.1:${port}`, close }
}

/** The proxy for Chromium, without a login (Chromium's SOCKS5 has none). socks5:// in a Chromium proxy rule hands the proxy the host name. */
export async function startChromiumSocks(lookup: Lookup): Promise<DnsSocks> {
  const { port, close } = await listen(null, lookup)
  return { url: `socks5://127.0.0.1:${port}`, close }
}
