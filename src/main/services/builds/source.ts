// The routes to the project's own files (src/shared/builds.ts), tried in this fixed order:
//   1. each web address through a Tor exit relay (learned ones from the signed door list, then
//      BUILDS_WEB_URLS; services/builds/doors.ts): the hosting account sees a Tor exit, never the
//      user's address;
//   2. each onion address over the same Tor (learned ones, then BUILDS_ONION_URLS);
//   3. as a last resort, each web address directly.
// Steps 1 and 2 share one Tor start. `webRefused` (src/main/app/web-door.ts: packaged builds only,
// never with BABIDIBOO_NO_WEB_DOOR) refuses step 3 only: a refused run never contacts a web address
// directly, but still reaches it through a Tor exit.
// A job runs whole on one address: a feed read is followed by its download on the same address and
// the same route. Each run logs which route it took.
//
// With a door book, every address the job runs on is also asked for the door list (doors.json), at
// the same time as the job and at most once per DOORS_EVERY_MS after a good answer; the book checks
// and keeps it. A missing or bad list never fails the job.
import { AppError } from '@shared/errors'
import { createPoliteClient, type PoliteClient } from '../../http/polite'
import { socksTransport } from '../../http/socks'
import { BUILDS_ONION_URLS, BUILDS_WEB_URLS } from '@shared/builds'
import { DOORS_FILE, type DoorBook } from './doors'
import type { Tor, TorLease } from './tor'

/** One request over Tor: a circuit takes seconds to build, and an update slice is 8 MiB. */
export const TOR_REQUEST_TIMEOUT_MS = 120_000

/** The door list is asked for again only this long after a good answer. */
export const DOORS_EVERY_MS = 60 * 60 * 1000

export interface BuildsRoute {
  via: 'tor' | 'web'
  /** The builds folder, no trailing slash: a web address (directly or through a Tor exit) or an onion address. */
  base: string
  /** Every request of the job goes through this client. */
  http: PoliteClient
  /** Tor's SOCKS5 "127.0.0.1:<port>" for Electron's own downloads (electron-updater) over Tor; null on the direct route. */
  socks: string | null
}

export interface BuildsSource {
  /**
   * Runs `job` over Tor (each web address through an exit, then each onion address), then directly
   * at each web address unless refused, until one does the job. Rejects with the last error, or a
   * NETWORK AppError when nothing could be tried. `what` names the job in the log.
   */
  run<T>(what: string, job: (route: BuildsRoute) => Promise<T>): Promise<T>
}

export interface BuildsSourceOptions {
  /** The web route's client. */
  http: PoliteClient
  /** Null where Tor cannot run (tests of other services); only the direct route is left then. */
  tor: Tor | null
  /**
   * Why this run may not contact web addresses directly (webDoorRefusal), or null when it may.
   * Required, so every caller decides: only a packaged build passes null.
   */
  webRefused: string | null
  /** Why this run may not reach the builds service by any route (buildsRefusal): every job fails at once. */
  refused?: string | null
  /**
   * The addresses to try and where the door list goes. Without one, only onionUrls and webUrls are
   * tried and no door list is asked for (tests of other services).
   */
  doors?: DoorBook
  onionUrls?: readonly string[]
  webUrls?: readonly string[]
  log?: (message: string) => void
  /** The Tor route's client for a SOCKS address. Tests inject a replay. */
  torHttp?: (socks: string) => PoliteClient
  now?: () => number
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** A client whose requests go through Tor's SOCKS5 port at `address`, with the long timeout. */
function torClient(address: string): PoliteClient {
  const transport = socksTransport(address)
  return createPoliteClient({ transport: (request) => transport({ ...request, timeoutMs: request.timeoutMs ?? TOR_REQUEST_TIMEOUT_MS }) })
}

export function createBuildsSource(options: BuildsSourceOptions): BuildsSource {
  const { http, tor, webRefused, doors, refused = null } = options
  const onionUrls = options.onionUrls ?? BUILDS_ONION_URLS
  const webUrls = options.webUrls ?? BUILDS_WEB_URLS
  const log = options.log ?? ((message: string) => console.info(`[builds] ${message}`))
  const now = options.now ?? Date.now
  const torHttp = options.torHttp ?? torClient
  let doorsReadAt = -Infinity

  /** Logs why the job cannot run and fails it. */
  const fail = (what: string, why: string): never => {
    log(`${what}: ${why}`)
    throw new AppError('NETWORK', `${what}: ${why}`)
  }

  /** Asks the address for the door list and hands it to the book. Never rejects. */
  const readDoors = async (at: BuildsRoute): Promise<void> => {
    if (!doors || now() - doorsReadAt < DOORS_EVERY_MS) return
    try {
      const document = await at.http.text({ url: `${at.base}/${DOORS_FILE}` })
      doorsReadAt = now()
      doors.learn(document, at.base)
    } catch (error) {
      log(`door list from ${at.base} not read (${reason(error)})`)
    }
  }

  /** The job on one address, with the door list asked for alongside; settles once both have. */
  const attempt = async <T>(at: BuildsRoute, job: (route: BuildsRoute) => Promise<T>): Promise<T> => {
    const listing = readDoors(at)
    try {
      return await job(at)
    } finally {
      await listing
    }
  }

  /** Tries `bases` in order on one route; the first result, or throws the last error. */
  const each = async <T>(what: string, bases: string[], on: (base: string) => BuildsRoute, label: string, job: (route: BuildsRoute) => Promise<T>): Promise<T> => {
    let lastError: unknown
    for (const [i, base] of bases.entries()) {
      try {
        const result = await attempt(on(base), job)
        log(`${what}: done ${label} at ${base}`)
        return result
      } catch (error) {
        lastError = error
        log(`${what}: failed ${label} at ${base} (${reason(error)})${i < bases.length - 1 ? '; trying the next address' : ''}`)
      }
    }
    throw lastError
  }

  const webs = () => (doors ? doors.webs() : [...webUrls])

  async function overTor<T>(what: string, job: (route: BuildsRoute) => Promise<T>): Promise<T> {
    const bases = [...webs(), ...(doors ? doors.onions() : onionUrls)]
    if (!bases.length) fail(what, 'no address to reach over Tor')
    if (!tor) fail(what, 'Tor cannot run here')
    let lease: TorLease
    try {
      lease = await tor!.acquire()
    } catch (error) {
      return fail(what, `Tor did not start (${reason(error)})`)
    }
    try {
      const client = torHttp(lease.socks)
      return await each(what, bases, (base) => ({ via: 'tor', base, http: client, socks: lease.socks }), 'over Tor', job)
    } catch (error) {
      throw new AppError('NETWORK', `${what}: no address answered over Tor (${reason(error)})`, { cause: error })
    } finally {
      lease.release()
    }
  }

  async function direct<T>(what: string, job: (route: BuildsRoute) => Promise<T>): Promise<T> {
    const bases = webs()
    if (!bases.length) fail(what, 'every web address is retired')
    return each(what, bases, (base) => ({ via: 'web', base, http, socks: null }), 'over the web address', job)
  }

  return {
    async run(what, job) {
      // Contacts nothing, Tor not even started; the run logged the refusal once at start.
      if (refused !== null) throw new AppError('NETWORK', `${what}: the builds service is refused for this run (${refused})`)
      try {
        return await overTor(what, job)
      } catch (error) {
        if (webRefused !== null) {
          log(`${what}: not trying the web address directly (${webRefused})`)
          throw error
        }
        log(`${what}: trying the web address directly`)
        return direct(what, job)
      }
    }
  }
}
