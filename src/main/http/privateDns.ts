// Private DNS (SPEC › Private DNS). Internet providers often block indexer sites in their DNS
// (France: court-ordered blocks of torrent sites), so the app looks every name up itself over
// encrypted DNS (DNS-over-HTTPS) and never asks the computer's DNS. There is no switch and no
// fallback: a failed lookup is tried again a few times over about 6 s (a network blip passes), and
// when none of the DoH servers answers by then, the lookup fails and the user is told why.
// One resolver for everything the app and its helper programs reach:
// - Chromium (windows, check windows, electron-updater): app.configureHostResolver, 'secure' mode
//   with DOH_SERVERS. Chromium reaches Mullvad's DoH server by the address in DOH_BOOTSTRAP
//   (a host-resolver rule), so not even the DoH server's own name goes to the computer's DNS.
//   Secure mode skips Chromium's certificate fetches (AIA, OCSP, CRL: secure DNS off), so every
//   session also goes through a local SOCKS5 proxy that resolves here (electronDns.ts,
//   routeChromiumThrough): through a proxy, Chromium looks no name up itself.
// - Node's fetch and sockets: `lookup` below asks Chromium's resolver (net.resolveHost, same DoH
//   servers). TLS still checks the host name.
// - The torrent helper asks main for every name (torrent/index.ts, `resolve` events); yt-dlp goes
//   through a local SOCKS5 proxy that resolves here (http/dnsSocks.ts).
// Left alone: IP addresses, names only this computer or network knows (isLocalName), and traffic
// sent through a SOCKS proxy that resolves names itself (Tor, the torrent proxy).
import { isIP } from 'node:net'
import { setTimeout as delay } from 'node:timers/promises'

/**
 * Tried in this order; Chromium moves to the next one when a server fails.
 * Mullvad first: Swedish, no logs, no filtering, and not named in the French court orders that
 * made Google, Cloudflare and Quad9 block sites in their resolvers. Quad9 (unfiltered, 9.9.9.10)
 * and Cloudflare next as big, reliable back-ups. Those two are written as IP addresses (their
 * certificates cover them); Mullvad's certificate has no address in it, so it goes by name and
 * DOH_BOOTSTRAP gives Chromium its address.
 */
export const DOH_SERVERS: readonly string[] = [
  'https://dns.mullvad.net/dns-query',
  'https://9.9.9.10/dns-query',
  'https://1.1.1.1/dns-query'
]

/** Addresses of the DoH servers named by host name (mullvad.net/en/help/dns-over-https-and-dns-over-tls). */
export const DOH_BOOTSTRAP: Readonly<Record<string, string>> = { 'dns.mullvad.net': '194.242.2.2' }

/**
 * The DoH servers for a program the app starts (lyrebird, the Tor bridge transport: BABIDIBOO_DOH),
 * space separated, a server named by host name followed by "@<its address>".
 */
export function dohServersForPrograms(): string {
  return DOH_SERVERS.map((server) => {
    const address = DOH_BOOTSTRAP[new URL(server).hostname]
    return address ? `${server}@${address}` : server
  }).join(' ')
}

/** Chromium's --host-resolver-rules value: DoH server names map straight to their addresses. */
export function hostResolverRules(): string {
  return Object.entries(DOH_BOOTSTRAP)
    .map(([name, address]) => `MAP ${name} ${address}`)
    .join(', ')
}

/** While the DoH servers stay unreachable, the user is told again at most this often. */
export const UNREACHABLE_NOTICE_MS = 5 * 60_000

export interface ResolvedAddress {
  address: string
  family: 4 | 6
}

/** Chromium's answer when DoH worked and the name does not exist. */
export const NAME_NOT_FOUND = 'net::ERR_NAME_NOT_RESOLVED'

/** Chromium dropped the request because the computer's network changed under it (Wi-Fi blip, VPN or Tailscale coming up). */
export const NETWORK_CHANGED = 'net::ERR_NETWORK_CHANGED'

/**
 * Waits before each new try of a lookup that failed for any reason but "no such name": a network
 * blip passes within a few seconds, so only a failure that outlasts all of them (about 6 s) is told.
 */
export const RETRY_WAITS_MS: readonly number[] = [500, 1500, 4000]

/** The first wait after NETWORK_CHANGED: the network is already back, try again almost at once. */
export const NETWORK_CHANGED_WAIT_MS = 250

/** Error code of a lookup that failed because no DoH server answered. */
export const DNS_UNREACHABLE = 'EPRIVATEDNS'

export interface DnsHost {
  /** Points Chromium's resolver at DOH_SERVERS, secure mode only. */
  configure(): void
  /** Chromium's resolver (net.resolveHost). Rejects with an Error whose message is Chromium's net error. */
  resolve(hostname: string): Promise<ResolvedAddress[]>
  /** The computer's own DNS (getaddrinfo), for local names only. */
  system(hostname: string): Promise<ResolvedAddress[]>
}

export interface PrivateDnsOptions {
  host: DnsHost
  /** No DoH server answered: tell the user (called at most every UNREACHABLE_NOTICE_MS). */
  onUnreachable?: () => void
  now?: () => number
  /** Waits between tries; tests pass one that returns at once. */
  sleep?: (ms: number) => Promise<void>
  log?: (message: string, error?: unknown) => void
}

export interface PrivateDns {
  /**
   * IPv4 addresses first. A site can tie what it hands out to the address it was asked from (a
   * Cloudflare pass is refused from any other), so Chromium's proxy and Node's fetch must leave
   * the same way: both try this list in order, and IPv6 only when IPv4 does not connect.
   * Rejects with code ENOTFOUND (no such name) or DNS_UNREACHABLE (no DoH server answered).
   */
  lookup(hostname: string): Promise<ResolvedAddress[]>
}

/**
 * Names only this computer or this network knows: never sent to a public DoH server.
 * Single labels ("nas"), localhost and the private-use suffixes.
 */
export function isLocalName(hostname: string): boolean {
  const name = hostname.toLowerCase().replace(/\.$/, '')
  if (!name.includes('.')) return true
  return /\.(localhost|local|lan|home|internal|intranet|home\.arpa)$/.test(name)
}

export function createPrivateDns({ host, onUnreachable = () => {}, now = Date.now, sleep = delay, log = () => {} }: PrivateDnsOptions): PrivateDns {
  /** When the user was last told the DoH servers are unreachable; -Infinity = never. */
  let toldAt = Number.NEGATIVE_INFINITY
  /** Lookups under way: a second ask for the same name waits for the first instead of asking again. */
  const inFlight = new Map<string, Promise<ResolvedAddress[]>>()

  host.configure()

  async function resolve(hostname: string): Promise<ResolvedAddress[]> {
    for (let attempt = 0; ; attempt++) {
      try {
        return (await host.resolve(hostname)).toSorted((a, b) => a.family - b.family)
      } catch (error) {
        if (error instanceof Error && error.message === NAME_NOT_FOUND) throw notFound(hostname)
        const wait = attempt === 0 && error instanceof Error && error.message === NETWORK_CHANGED ? NETWORK_CHANGED_WAIT_MS : RETRY_WAITS_MS[attempt]
        if (wait === undefined) {
          log(`private DNS unreachable looking up ${hostname} after ${attempt + 1} tries`, error)
          if (now() - toldAt >= UNREACHABLE_NOTICE_MS) {
            toldAt = now()
            onUnreachable()
          }
          throw unreachable(hostname, error)
        }
        log(`looking up ${hostname} failed (${error instanceof Error ? error.message : String(error)}); retry ${attempt + 1}/${RETRY_WAITS_MS.length} in ${wait} ms`)
        await sleep(wait)
      }
    }
  }

  return {
    async lookup(hostname) {
      const literal = hostname.replace(/^\[(.*)\]$/, '$1')
      const family = isIP(literal)
      if (family !== 0) return [{ address: literal, family: family as 4 | 6 }]
      if (isLocalName(hostname)) return host.system(hostname)
      const running = inFlight.get(hostname)
      if (running) return running
      const lookup = resolve(hostname).finally(() => inFlight.delete(hostname))
      inFlight.set(hostname, lookup)
      return lookup
    }
  }
}

/** The error Node's own lookup gives for a name that does not exist. */
function notFound(hostname: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`getaddrinfo ENOTFOUND ${hostname}`)
  error.code = 'ENOTFOUND'
  error.syscall = 'getaddrinfo'
  return error
}

function unreachable(hostname: string, cause: unknown): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(`private DNS servers unreachable, cannot look up ${hostname}`, { cause })
  error.code = DNS_UNREACHABLE
  error.syscall = 'getaddrinfo'
  return error
}

type LookupCallback = (error: NodeJS.ErrnoException | null, address: string | ResolvedAddress[], family?: number) => void

/**
 * net.connect's `lookup` option over an async resolver. Handles both shapes Node asks for:
 * `all: true` (happy eyeballs, the default) and a single address, and a fixed family.
 */
export function connectLookup(resolve: (hostname: string) => Promise<ResolvedAddress[]>) {
  return (hostname: string, options: { family?: number | string; all?: boolean }, callback: LookupCallback): void => {
    const family = options.family === 'IPv4' ? 4 : options.family === 'IPv6' ? 6 : Number(options.family ?? 0)
    resolve(hostname).then(
      (found) => {
        const list = family === 4 || family === 6 ? found.filter((a) => a.family === family) : found
        const first = list[0]
        if (!first) return callback(notFound(hostname), options.all ? [] : '')
        if (options.all) return callback(null, list)
        return callback(null, first.address, first.family)
      },
      (error: NodeJS.ErrnoException) => callback(error, options.all ? [] : '')
    )
  }
}
