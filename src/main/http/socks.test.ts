import { createServer, type Server, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import { afterEach, describe, expect, it } from 'vitest'
import { MAX_REDIRECTS, socksReach, socksTransport } from './socks'

// A stand-in SOCKS5 proxy on the loopback interface (no outside network): it records what it was
// asked to connect to and answers the tunneled request itself.
interface Fake {
  address: string
  connects: { host: string; port: number }[]
  /** The address type of each CONNECT: 3 = a host name, left for the proxy to resolve. */
  addressTypes: number[]
  requests: string[]
  /** Connections the app closed or dropped. */
  closed: number
}

let servers: Server[] = []
afterEach(() => {
  for (const server of servers) server.close()
  servers = []
})

async function fakeProxy(
  behaviour: { methodReply?: number[]; connectReply?: number; answer?: string; answerFor?: (host: string) => string; hangAfterConnect?: boolean } = {}
): Promise<Fake> {
  const fake: Fake = { address: '', connects: [], addressTypes: [], requests: [], closed: 0 }
  const server = createServer((socket: Socket) => {
    let stage = 0
    let host = ''
    let buffer = Buffer.alloc(0)
    socket.on('error', () => {})
    socket.on('close', () => fake.closed++)
    socket.on('data', (chunk) => {
      buffer = Buffer.concat([buffer, chunk])
      if (stage === 0) {
        if (buffer.length < 3) return
        buffer = buffer.subarray(3)
        stage = 1
        socket.write(Buffer.from(behaviour.methodReply ?? [5, 0]))
        if (behaviour.methodReply && behaviour.methodReply[1] !== 0) return
      }
      if (stage === 1) {
        if (buffer.length < 5 || buffer.length < 5 + buffer[4]! + 2) return
        const length = buffer[4]!
        fake.addressTypes.push(buffer[3]!)
        host = buffer.subarray(5, 5 + length).toString()
        fake.connects.push({ host, port: buffer.readUInt16BE(5 + length) })
        buffer = buffer.subarray(5 + length + 2)
        stage = 2
        socket.write(Buffer.from([5, behaviour.connectReply ?? 0, 0, 1, 0, 0, 0, 0, 0, 0]))
        if (behaviour.connectReply) return
      }
      const length = Number(/content-length: (\d+)/.exec(buffer.toString())?.[1] ?? 0)
      if (stage === 2 && buffer.includes('\r\n\r\n') && buffer.length >= buffer.indexOf('\r\n\r\n') + 4 + length) {
        fake.requests.push(buffer.toString())
        if (behaviour.hangAfterConnect) return
        socket.end(behaviour.answerFor?.(host) ?? behaviour.answer ?? 'HTTP/1.0 200 OK\r\ncontent-type: text/plain\r\n\r\n138.199.15.168')
      }
    })
  })
  servers.push(server)
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  fake.address = `127.0.0.1:${(server.address() as AddressInfo).port}`
  return fake
}

const decode = (body: Uint8Array): string => new TextDecoder().decode(body)

describe('a request through a SOCKS5 proxy', () => {
  it('asks the proxy for the host by name and reads the answer', async () => {
    const proxy = await fakeProxy()
    const answer = await socksTransport(proxy.address)({ url: 'http://echo.example/ip?format=text', headers: { 'user-agent': 'babidiboo/0' } })
    expect(proxy.connects).toEqual([{ host: 'echo.example', port: 80 }])
    expect(answer.status).toBe(200)
    expect(decode(answer.body)).toBe('138.199.15.168')
    expect(answer.headers['content-type']).toBe('text/plain')
    expect(proxy.requests[0]).toMatch(/^GET \/ip\?format=text HTTP\/1\.0\r\n/)
    expect(proxy.requests[0]).toContain('host: echo.example')
    expect(proxy.requests[0]).toContain('user-agent: babidiboo/0')
  })

  it("never resolves the target's name itself: only the proxy's own name is looked up", async () => {
    const proxy = await fakeProxy()
    const looked: string[] = []
    const port = proxy.address.split(':')[1]
    const lookup = async (hostname: string) => (looked.push(hostname), [{ address: '127.0.0.1', family: 4 as const }])
    await socksTransport(`localhost:${port}`, lookup)({ url: 'http://builds.example.org/doors.json' })
    expect(looked).toEqual(['localhost'])
    expect(proxy.addressTypes).toEqual([3])
    expect(proxy.connects).toEqual([{ host: 'builds.example.org', port: 80 }])
  })

  it('passes the port of the address on', async () => {
    const proxy = await fakeProxy()
    await socksTransport(proxy.address)({ url: 'http://echo.example:8080/' })
    expect(proxy.connects[0]).toEqual({ host: 'echo.example', port: 8080 })
  })

  it('passes an error status on as a status', async () => {
    const proxy = await fakeProxy({ answer: 'HTTP/1.0 429 Too Many Requests\r\nretry-after: 5\r\n\r\n' })
    const answer = await socksTransport(proxy.address)({ url: 'http://echo.example/' })
    expect(answer.status).toBe(429)
    expect(answer.headers['retry-after']).toBe('5')
  })

  it('fails when the proxy refuses the connection', async () => {
    const proxy = await fakeProxy({ connectReply: 5 })
    await expect(socksTransport(proxy.address)({ url: 'http://echo.example/' })).rejects.toThrow(/refused/)
  })

  it('fails when the proxy wants a login', async () => {
    const proxy = await fakeProxy({ methodReply: [5, 0xff] })
    await expect(socksTransport(proxy.address)({ url: 'http://echo.example/' })).rejects.toThrow(/login/)
  })

  it('fails when nothing listens at the proxy address', async () => {
    const proxy = await fakeProxy()
    const [host, port] = proxy.address.split(':')
    servers.pop()!.close()
    await expect(socksTransport(`${host}:${port}`)({ url: 'http://echo.example/' })).rejects.toThrow()
  })

  it('gives up after the time it was given when the far end never answers', async () => {
    const proxy = await fakeProxy({ hangAfterConnect: true })
    await expect(socksTransport(proxy.address)({ url: 'http://echo.example/', timeoutMs: 150 })).rejects.toThrow(/timed out/)
  })

  it('follows a redirect to another host, asking the proxy for each by name and keeping the headers', async () => {
    const proxy = await fakeProxy({
      answerFor: (host) =>
        host === 'releases.example' ? 'HTTP/1.0 302 Found\r\nlocation: http://files.example/asset?sig=1\r\n\r\n' : 'HTTP/1.0 200 OK\r\n\r\npart'
    })
    const answer = await socksTransport(proxy.address)({ url: 'http://releases.example/latest/download/app.zip', headers: { range: 'bytes=0-3' } })
    expect(proxy.connects).toEqual([
      { host: 'releases.example', port: 80 },
      { host: 'files.example', port: 80 }
    ])
    expect(answer.status).toBe(200)
    expect(decode(answer.body)).toBe('part')
    expect(proxy.requests[1]).toMatch(/^GET \/asset\?sig=1 HTTP\/1\.0\r\n/)
    expect(proxy.requests[1]).toContain('range: bytes=0-3')
  })

  it('gives up on a redirect loop', async () => {
    const proxy = await fakeProxy({ answer: 'HTTP/1.0 301 Moved\r\nlocation: /again\r\n\r\n' })
    await expect(socksTransport(proxy.address)({ url: 'http://loop.example/' })).rejects.toThrow(/more than 5 redirects/)
    expect(proxy.connects).toHaveLength(MAX_REDIRECTS + 1)
  })

  it('passes a redirect without a location on as it is', async () => {
    const proxy = await fakeProxy({ answer: 'HTTP/1.0 304 Not Modified\r\n\r\n' })
    expect((await socksTransport(proxy.address)({ url: 'http://echo.example/' })).status).toBe(304)
    expect(proxy.connects).toHaveLength(1)
  })

  it('refuses a redirect to an address it cannot fetch', async () => {
    const proxy = await fakeProxy({ answer: 'HTTP/1.0 302 Found\r\nlocation: ftp://files.example/x\r\n\r\n' })
    await expect(socksTransport(proxy.address)({ url: 'http://releases.example/' })).rejects.toThrow(/unsupported address ftp:/)
    expect(proxy.connects).toHaveLength(1)
  })

  it('leaves a redirect alone when asked to: what the request carries is for that host only', async () => {
    const proxy = await fakeProxy({ answer: 'HTTP/1.0 302 Found\r\nlocation: http://elsewhere.example/\r\n\r\n' })
    const answer = await socksTransport(proxy.address)({ url: 'http://echo.example/', headers: { cookie: 'key=1' }, redirect: 'manual' })
    expect(answer.status).toBe(302)
    expect(proxy.connects).toEqual([{ host: 'echo.example', port: 80 }])
  })

  it('sends a form whole, with its length in bytes', async () => {
    const proxy = await fakeProxy()
    const answer = await socksTransport(proxy.address)({ url: 'http://echo.example/login', method: 'POST', body: 'name=é&b=2' })
    expect(answer.status).toBe(200)
    expect(proxy.requests[0]).toMatch(/^POST \/login HTTP\/1\.0\r\n/)
    expect(proxy.requests[0]).toContain('content-length: 11\r\n')
    expect(proxy.requests[0]).toMatch(/\r\n\r\nname=é&b=2$/)
  })

  it('drops the connection at once when the request is no longer wanted', async () => {
    const proxy = await fakeProxy({ hangAfterConnect: true })
    const unwanted = new AbortController()
    const answer = socksTransport(proxy.address)({ url: 'http://echo.example/', signal: unwanted.signal })
    const failed = expect(answer).rejects.toThrow(/stopped/)
    await expect.poll(() => proxy.requests.length).toBe(1)
    unwanted.abort()
    await failed
    await expect.poll(() => proxy.closed).toBe(1)
  })

  it('refuses what it cannot do', async () => {
    const proxy = await fakeProxy()
    await expect(socksTransport(proxy.address)({ url: 'ftp://echo.example/' })).rejects.toThrow(/unsupported/)
    await expect(socksTransport(proxy.address)({ url: 'http://echo.example/', method: 'PUT' })).rejects.toThrow(/only GET and POST/)
    expect(proxy.connects).toEqual([])
  })
})

describe('socksReach', () => {
  it('opens a tunnel to the host and port of the address, by name, and sends nothing through it', async () => {
    const fake = await fakeProxy()
    await socksReach(fake.address, 'http://example2abc.onion/doors.json', 5_000)
    expect(fake.connects).toEqual([{ host: 'example2abc.onion', port: 80 }])
    expect(fake.addressTypes).toEqual([3])
    expect(fake.requests).toEqual([])
  })

  it('rejects when the proxy cannot reach it', async () => {
    const fake = await fakeProxy({ connectReply: 4 })
    await expect(socksReach(fake.address, 'http://example2abc.onion', 5_000)).rejects.toThrow(/refused the connection \(code 4\)/)
  })
})
