// The test network guard (test/setup/no-network.ts) refuses every way out of the machine and still
// lets tests talk to themselves over loopback.
import dgram from 'node:dgram'
import dns from 'node:dns'
import { lookup as esmLookup } from 'node:dns'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import tls from 'node:tls'
import { once } from 'node:events'
import { text } from 'node:stream/consumers'
import { afterEach, describe, expect, it } from 'vitest'

const violations = (globalThis as typeof globalThis & Record<symbol, string[]>)[Symbol.for('babidiboo.test.networkViolations')]!
const opened: { close(): void }[] = []

afterEach(() => {
  for (const handle of opened.splice(0)) handle.close()
})

/** Runs `attempt`, expects the guard's refusal naming `target`, and takes it off the list so the test passes. */
async function expectRefused(target: string, attempt: () => unknown): Promise<void> {
  let failure: unknown = null
  try {
    await attempt()
  } catch (error) {
    failure = error
  }
  expect(String((failure as Error | null)?.message)).toContain(`Live network call in a test: `)
  expect(String((failure as Error).message)).toContain(target)
  expect(violations.splice(0)).toEqual([(failure as Error).message])
}

describe('test network guard', () => {
  it('refuses fetch to https://example.com', async () => {
    await expectRefused('https://example.com', () => fetch('https://example.com'))
  })

  it('refuses net.connect to 1.1.1.1:443', async () => {
    await expectRefused('1.1.1.1:443', () => net.connect(443, '1.1.1.1'))
    await expectRefused('1.1.1.1:443', () => net.createConnection({ host: '1.1.1.1', port: 443 }))
    await expectRefused('1.1.1.1:443', () => new net.Socket().connect(443, '1.1.1.1'))
  })

  it('refuses tls.connect to a host name', async () => {
    await expectRefused('example.com:443', () => tls.connect({ host: 'example.com', port: 443, servername: 'example.com' }))
  })

  it('refuses http.get and https.get', async () => {
    await expectRefused('example.com:80', () => http.get('http://example.com/'))
    await expectRefused('1.1.1.1:80', () => http.get('http://1.1.1.1/'))
    await expectRefused('example.com:443', () => https.get('https://example.com/'))
  })

  it('refuses a UDP send to 9.9.9.9:53 and a UDP connect', async () => {
    const socket = dgram.createSocket('udp4')
    opened.push(socket)
    await expectRefused('9.9.9.9', () => socket.send(Buffer.from('x'), 53, '9.9.9.9'))
    await expectRefused('9.9.9.9', () => socket.connect(53, '9.9.9.9'))
  })

  it("refuses dns.lookup('example.com') in every form", async () => {
    await expectRefused('example.com', () => dns.lookup('example.com', () => {}))
    await expectRefused('example.com', () => esmLookup('example.com', () => {}))
    await expectRefused('example.com', () => dns.promises.lookup('example.com'))
    await expectRefused('example.com', () => dns.resolve4('example.com', () => {}))
    await expectRefused('example.com', () => dns.promises.resolveTxt('example.com'))
    await expectRefused('example.com', () => new dns.Resolver().resolve('example.com', () => {}))
    await expectRefused('example.com', () => new dns.promises.Resolver().resolve6('example.com'))
  })

  it('fails the test even when the caller swallows the refusal', () => {
    try {
      net.connect(443, '1.1.1.1')
    } catch {
      // A retry loop or "network down" branch would land here.
    }
    expect(violations.splice(0)).toHaveLength(1)
  })

  it('still lets a test talk to itself over loopback', async () => {
    const server = net.createServer((socket) => socket.pipe(socket))
    opened.push(server)
    await once(server.listen(0, '127.0.0.1'), 'listening')
    const { port } = server.address() as net.AddressInfo
    for (const host of ['127.0.0.1', 'localhost']) {
      const client = net.connect(port, host)
      await once(client, 'connect')
      client.end('ping')
      expect(await text(client)).toBe('ping')
    }

    const web = http.createServer((_req, res) => res.end('pong'))
    opened.push(web)
    await once(web.listen(0, '127.0.0.1'), 'listening')
    const [res] = (await once(http.get(`http://127.0.0.1:${(web.address() as net.AddressInfo).port}/`), 'response')) as [http.IncomingMessage]
    expect(await text(res)).toBe('pong')

    await expect(dns.promises.lookup('localhost')).resolves.toMatchObject({ address: expect.any(String) })
    expect(violations).toEqual([])
  })
})
