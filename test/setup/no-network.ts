// Tests never touch the network. Outside services are reached through an injected Transport
// (src/main/http/polite.ts); tests pass a replay transport (test/helpers/http.ts) with recorded
// replies from test/fixtures/<slice>/.
//
// This guard (setup file of both vitest projects) refuses every way out of the machine at the
// socket layer, so nothing in a test can reach an outside address however it gets there (SPEC ›
// Platforms, packages and hosting: tests cannot open non-loopback connections):
//   - net.Socket.prototype.connect: net, tls, http, https, http2, undici (fetch, WebSocket), jsdom;
//   - dgram sockets: send and connect;
//   - name lookups: dns.lookup / lookupService / resolve* / reverse, their promise forms, and both
//     Resolver classes;
//   - globalThis.fetch, stubbed before every test.
// Allowed: 127.0.0.0/8, ::1, `localhost`, and unix sockets / named pipes. A refused call throws
// right away and is also recorded, and afterEach fails the test that made it, so a caller that
// swallows the error (a retry loop, a "network down" branch) cannot hide it.
import dgram from 'node:dgram'
import dns from 'node:dns'
import net from 'node:net'
import { syncBuiltinESMExports } from 'node:module'
import { afterEach, beforeEach } from 'vitest'

/** Refused attempts since the last check; on globalThis so every test file's copy of this module shares it. */
const VIOLATIONS = Symbol.for('babidiboo.test.networkViolations')
const INSTALLED = Symbol.for('babidiboo.test.networkGuardInstalled')
type GuardGlobal = typeof globalThis & { [VIOLATIONS]?: string[]; [INSTALLED]?: true }
const g = globalThis as GuardGlobal
const violations = (g[VIOLATIONS] ??= [])

/** True for names and addresses that stay on this machine. */
export function isLoopback(host: string): boolean {
  const name = host.replace(/^\[|\]$/g, '').toLowerCase()
  if (name === 'localhost' || name.endsWith('.localhost')) return true
  if (net.isIPv4(name)) return name.startsWith('127.')
  if (net.isIPv6(name)) return name === '::1' || /^::ffff:127\./.test(name) || /^0*:0*:0*:0*:0*:0*:0*:0*1$/.test(name)
  return false
}

function refuse(what: string, target: string): never {
  const message = `Live network call in a test: ${what} to ${target}. Tests may only reach 127.0.0.0/8, ::1, localhost and local sockets; inject a replay transport instead.`
  violations.push(message)
  throw new Error(message)
}

type AnyFn = (...args: unknown[]) => unknown

function wrap<T extends object>(owner: T, key: string, check: (args: unknown[]) => void): void {
  const original = (owner as Record<string, unknown>)[key]
  if (typeof original !== 'function') return
  ;(owner as Record<string, unknown>)[key] = function (this: unknown, ...args: unknown[]) {
    check(args)
    return (original as AnyFn).apply(this, args)
  }
}

/** Where a Socket#connect call goes: null for a unix socket, named pipe or handle. */
function connectTarget(args: unknown[]): { host: string; port: unknown } | null {
  // net.connect() passes Socket#connect one normalized array: [options, callback].
  const first = Array.isArray(args[0]) ? args[0][0] : args[0]
  if (first !== null && typeof first === 'object') {
    // Same test as net: a truthy path is a local socket (http passes `path: null` for TCP).
    const options = first as { path?: unknown; host?: unknown; port?: unknown }
    if (options.path || options.port === undefined) return null
    return { host: typeof options.host === 'string' && options.host ? options.host : 'localhost', port: options.port }
  }
  if (typeof first === 'string' && !/^\d+$/.test(first)) return null // a path
  return { host: typeof args[1] === 'string' && args[1] ? args[1] : 'localhost', port: first }
}

const checkName = (what: string) => (args: unknown[]) => {
  const name = String(args[0])
  if (!isLoopback(name)) refuse(what, name)
}

const RESOLVE_METHODS = [
  'resolve',
  'resolve4',
  'resolve6',
  'resolveAny',
  'resolveCaa',
  'resolveCname',
  'resolveMx',
  'resolveNaptr',
  'resolveNs',
  'resolvePtr',
  'resolveSoa',
  'resolveSrv',
  'resolveTlsa',
  'resolveTxt',
  'reverse'
]

function install(): void {
  if (g[INSTALLED]) return
  g[INSTALLED] = true

  wrap(net.Socket.prototype, 'connect', (args) => {
    const target = connectTarget(args)
    if (target && !isLoopback(target.host)) refuse('socket connect', `${target.host}:${String(target.port)}`)
  })

  // dgram send(msg, …) and connect(port, …): the address is the first string after the first
  // argument; without one Node uses localhost.
  for (const method of ['send', 'connect']) {
    wrap(dgram.Socket.prototype, method, (args) => {
      const address = (args.slice(1).find((a) => typeof a === 'string') as string | undefined) ?? 'localhost'
      if (!isLoopback(address)) refuse(`UDP ${method}`, address)
    })
  }

  for (const api of [dns, dns.promises]) {
    wrap(api, 'lookup', checkName('DNS lookup'))
    wrap(api, 'lookupService', checkName('DNS reverse lookup'))
    for (const method of RESOLVE_METHODS) {
      wrap(api, method, checkName(`DNS ${method}`))
      wrap(api.Resolver.prototype, method, checkName(`DNS ${method}`))
    }
  }
  // ESM imports of node:dns (`import { lookup } from 'node:dns'`) read a copy of the exports.
  syncBuiltinESMExports()
}

install()

const refuseFetch = (input: unknown): never => {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : String((input as Request)?.url ?? input)
  return refuse('fetch', url)
}

beforeEach(() => {
  globalThis.fetch = refuseFetch as typeof fetch
  violations.length = 0
})

afterEach(() => {
  if (violations.length === 0) return
  const found = violations.splice(0)
  throw new Error(`The test tried to reach the network:\n${found.join('\n')}`)
})
