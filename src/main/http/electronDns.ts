// The real DnsHost (Electron's resolver and the system's) and the switch-over of Node's fetch.
// Only Electron-side files import this one (index.ts, the check window, the updater's host);
// privateDns.ts and its tests use the DnsHost interface.
import { lookup as systemLookup } from 'node:dns/promises'
import { app, net, session, type ProxyConfig, type Session } from 'electron'
import { Agent, setGlobalDispatcher } from 'undici'
import { startChromiumSocks } from './dnsSocks'
import { connectLookup, DOH_SERVERS, hostResolverRules, type DnsHost, type PrivateDns, type ResolvedAddress } from './privateDns'

/**
 * Before the app is ready: Chromium reaches the DoH servers named by host name at their known
 * address, so it never asks the computer's DNS for the DoH server itself.
 */
export function bootstrapChromiumDns(): void {
  app.commandLine.appendSwitch('host-resolver-rules', hostResolverRules())
}

export const electronDnsHost: DnsHost = {
  configure() {
    app.configureHostResolver({ secureDnsMode: 'secure', secureDnsServers: [...DOH_SERVERS] })
  },
  async resolve(hostname) {
    const { endpoints } = await net.resolveHost(hostname)
    return endpoints.flatMap((e): ResolvedAddress[] =>
      e.family === 'ipv4' ? [{ address: e.address, family: 4 }] : e.family === 'ipv6' ? [{ address: e.address, family: 6 }] : []
    )
  },
  async system(hostname) {
    const found = await systemLookup(hostname, { all: true })
    return found.map((a) => ({ address: a.address, family: a.family === 6 ? 6 : 4 }))
  }
}

/**
 * Every globalThis.fetch in the main process connects through `dns`. undici is pinned to the
 * version inside Electron's Node (process.versions.undici), so its global dispatcher is the one
 * Node's fetch reads.
 */
export function routeFetchThrough(dns: PrivateDns): void {
  setGlobalDispatcher(new Agent({ connect: { lookup: connectLookup(dns.lookup) } }))
}

let chromiumProxy: ProxyConfig | null = null
const routed = new WeakMap<Session, Promise<void>>()

/**
 * Secure mode does not cover every name Chromium looks up: its certificate fetches (AIA
 * intermediates, OCSP, CRL) run with secure DNS turned off "to prevent deadlock"
 * (CertNetFetcherURLLoader), so a site that sends an incomplete chain made Chromium ask the
 * computer's DNS for its CA's name. Through a socks5:// proxy Chromium looks nothing up: it hands
 * the name to the proxy. So every session goes through a local proxy that looks names up with
 * private DNS and connects straight out (dnsSocks.ts, startChromiumSocks); those fetches go
 * through the session's network context, so through its proxy too. Chromium never proxies
 * loopback addresses (localhost, 127.0.0.1, [::1]), and file:// and the app's own schemes never
 * touch the network, so the window's own pages load as before. net.resolveHost (`resolve` above)
 * is a lookup, not a request: still DoH, untouched by the proxy.
 * Call after the app is ready and before any session loads anything.
 */
export async function routeChromiumThrough(dns: PrivateDns): Promise<void> {
  const socks = await startChromiumSocks(dns.lookup)
  chromiumProxy = { mode: 'fixed_servers', proxyRules: socks.url }
  // Every session made from now on (the check window's, the updater's, any later partition).
  app.on('session-created', (created) => void routeSession(created))
  await routeSession(session.defaultSession)
}

/** The private-DNS proxy, for a session that switches between proxies (the updater's). */
export function chromiumPrivateProxy(): ProxyConfig {
  if (!chromiumProxy) throw new Error('Chromium is not routed through private DNS yet (routeChromiumThrough)')
  return chromiumProxy
}

/** Puts `ses` behind the private-DNS proxy; every call for the same session waits on the same setProxy. */
export function routeSession(ses: Session): Promise<void> {
  let done = routed.get(ses)
  if (!done) {
    done = ses.setProxy(chromiumPrivateProxy())
    routed.set(ses, done)
  }
  return done
}
