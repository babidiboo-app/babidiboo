// Real sockets on 127.0.0.1 only: a SOCKS5 client written out byte by byte, an echo server as the
// "site", and a fake private DNS that knows one name.
import { connect, createServer, type AddressInfo, type Server, type Socket } from 'node:net'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startChromiumSocks, startDnsSocks, type DnsSocks } from './dnsSocks'
import type { ResolvedAddress } from './privateDns'

let echo: Server
let echoPort: number
let socks: DnsSocks
let asked: string[]

beforeEach(async () => {
  echo = createServer((socket) => socket.pipe(socket))
  const listening = Promise.withResolvers<void>()
  echo.listen(0, '127.0.0.1', () => listening.resolve())
  await listening.promise
  // Listening on a TCP port: address() is an AddressInfo.
  const address = echo.address() as AddressInfo
  echoPort = address.port
  asked = []
  socks = await startDnsSocks(fakeDns)
})

async function fakeDns(hostname: string): Promise<ResolvedAddress[]> {
  asked.push(hostname)
  if (hostname === 'site.localhost') return [{ address: '127.0.0.1', family: 4 }]
  // Nothing listens on ::1 at the echo server's port: only the second address connects.
  if (hostname === 'second.localhost') return [{ address: '::1', family: 6 }, { address: '127.0.0.1', family: 4 }]
  if (hostname === 'blocked.localhost') throw Object.assign(new Error('unreachable'), { code: 'EPRIVATEDNS' })
  throw Object.assign(new Error(`getaddrinfo ENOTFOUND ${hostname}`), { code: 'ENOTFOUND' })
}

afterEach(async () => {
  await socks.close()
  const closed = Promise.withResolvers<void>()
  echo.close(() => closed.resolve())
  await closed.promise
})

/** Reads until `size` bytes arrived (or the socket ended). */
function collect(socket: Socket) {
  let data = Buffer.alloc(0)
  const waiters: { size: number; done(data: Buffer): void }[] = []
  const check = (): void => {
    const next = waiters[0]
    if (next && data.length >= next.size) {
      waiters.shift()
      const out = data.subarray(0, next.size)
      data = data.subarray(next.size)
      next.done(out)
    }
  }
  socket.on('data', (chunk: Buffer) => {
    data = Buffer.concat([data, chunk])
    check()
  })
  socket.on('end', () => {
    for (const w of waiters.splice(0)) w.done(data)
  })
  return (size: number): Promise<Buffer> => {
    const { promise, resolve } = Promise.withResolvers<Buffer>()
    waiters.push({ size, done: resolve })
    check()
    return promise
  }
}

async function open(user: string, password: string) {
  const url = new URL(socks.url)
  const socket = connect({ host: '127.0.0.1', port: Number(url.port) })
  const read = collect(socket)
  socket.write(Buffer.from([5, 1, 2]))
  expect([...(await read(2))]).toEqual([5, 2])
  socket.write(Buffer.concat([Buffer.from([1, user.length]), Buffer.from(user), Buffer.from([password.length]), Buffer.from(password)]))
  return { socket, read }
}

const connectByName = (name: string, port: number): Buffer =>
  Buffer.concat([Buffer.from([5, 1, 0, 3, name.length]), Buffer.from(name), Buffer.from([port >> 8, port & 0xff])])

describe('the local private-DNS proxy', () => {
  it('is a socks5h:// address on 127.0.0.1 with its own login', () => {
    expect(socks.url).toMatch(/^socks5h:\/\/[0-9a-f]{24}:[0-9a-f]{48}@127\.0\.0\.1:\d+$/)
  })

  it('looks the name up with private DNS, connects, and carries the bytes both ways', async () => {
    const url = new URL(socks.url)
    const { socket, read } = await open(url.username, url.password)
    expect([...(await read(2))]).toEqual([1, 0])
    socket.write(connectByName('site.localhost', echoPort))
    expect((await read(10))[1]).toBe(0)
    socket.write('hello')
    expect((await read(5)).toString()).toBe('hello')
    expect(asked).toEqual(['site.localhost'])
    socket.destroy()
  })

  it('answers "host unreachable" when the name does not exist or private DNS cannot be reached', async () => {
    const url = new URL(socks.url)
    for (const name of ['nowhere.localhost', 'blocked.localhost']) {
      const { socket, read } = await open(url.username, url.password)
      await read(2)
      socket.write(connectByName(name, echoPort))
      expect((await read(10))[1]).toBe(4)
      socket.destroy()
    }
    expect(asked).toEqual(['nowhere.localhost', 'blocked.localhost'])
  })

  it('refuses a wrong login before anything is looked up', async () => {
    const { socket, read } = await open('someone', 'else')
    expect([...(await read(2))]).toEqual([1, 1])
    socket.destroy()
    expect(asked).toEqual([])
  })

  it('refuses a client that offers no login', async () => {
    const socket = connect({ host: '127.0.0.1', port: Number(new URL(socks.url).port) })
    const read = collect(socket)
    socket.write(Buffer.from([5, 1, 0]))
    expect([...(await read(2))]).toEqual([5, 0xff])
    socket.destroy()
    expect(asked).toEqual([])
  })
})

describe("Chromium's private-DNS proxy", () => {
  let chromium: DnsSocks
  beforeEach(async () => {
    chromium = await startChromiumSocks(fakeDns)
  })
  afterEach(() => chromium.close())

  /** Opens a connection that offers `methods` (0: no login, 2: username/password), as Chromium offers [0]. */
  async function greet(methods: number[]) {
    const socket = connect({ host: '127.0.0.1', port: Number(new URL(chromium.url).port) })
    const read = collect(socket)
    socket.write(Buffer.from([5, methods.length, ...methods]))
    return { socket, read, answer: [...(await read(2))] }
  }

  it('is a socks5:// proxy rule on 127.0.0.1, without a login (Chromium has none)', () => {
    expect(chromium.url).toMatch(/^socks5:\/\/127\.0\.0\.1:\d+$/)
    expect(chromium.url).not.toBe(socks.url)
  })

  it('takes a client without a login, looks the name up with private DNS and carries the bytes', async () => {
    const { socket, read, answer } = await greet([0])
    expect(answer).toEqual([5, 0])
    socket.write(connectByName('site.localhost', echoPort))
    expect((await read(10))[1]).toBe(0)
    socket.write('hello')
    expect((await read(5)).toString()).toBe('hello')
    expect(asked).toEqual(['site.localhost'])
    socket.destroy()
  })

  it('tries the next address when the first does not connect', async () => {
    const { socket, read } = await greet([0])
    socket.write(connectByName('second.localhost', echoPort))
    expect((await read(10))[1]).toBe(0)
    socket.write('hello')
    expect((await read(5)).toString()).toBe('hello')
    socket.destroy()
  })

  it('answers "host unreachable" when private DNS has no answer, without asking anything else', async () => {
    const { socket, read } = await greet([0])
    socket.write(connectByName('blocked.localhost', echoPort))
    expect((await read(10))[1]).toBe(4)
    expect(asked).toEqual(['blocked.localhost'])
    socket.destroy()
  })

  it('connects to an address as it is, looking nothing up', async () => {
    const { socket, read } = await greet([0])
    socket.write(Buffer.from([5, 1, 0, 1, 127, 0, 0, 1, echoPort >> 8, echoPort & 0xff]))
    expect((await read(10))[1]).toBe(0)
    socket.write('hi')
    expect((await read(2)).toString()).toBe('hi')
    expect(asked).toEqual([])
    socket.destroy()
  })

  it('refuses a client that can only log in', async () => {
    const { socket, answer } = await greet([2])
    expect(answer).toEqual([5, 0xff])
    socket.destroy()
  })
})
