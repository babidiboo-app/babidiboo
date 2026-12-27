// Tor runs only while something needs it: the helper is started in `tor-proxy` mode on the first
// acquire() and stopped when the last lease is released. Update checks leave at least 10 minutes
// between them (updater CHECK_EVERY_MS, counted from the end of a check), and a warm Tor would hold
// circuits and a process for nothing meanwhile; its state folder keeps the directory information,
// so a later start takes seconds, not the first start's minute. Concurrent users (an update check
// and a recommended-sites refresh) share one start, which arti requires anyway: one process per
// state folder.
//
// On a network that blocks Tor a plain start never finishes, or finishes (some directory copy was
// reachable) without any relay to build a path through. So a start counts only once Tor has
// opened a connection to one of the project's onion addresses (`probe`). The built-in bridges,
// obfs4 then snowflake (helpers/torrent/src/bridges.rs), are the other ways, with no setting to turn
// on. Ways are not waited out one after the other: a way that has not reached an onion within
// HEAD_START_MS gets the next one started beside it (each way has its own state folder), and the
// first to reach an onion wins; the others are stopped. Waiting a direct start out cost two
// minutes on a network where direct Tor only sometimes works, while "looking for a new version"
// sat on screen. The way that won is remembered and started first next time; a remembered way
// that fails (no start, or no onion reached) is forgotten, so after a move to another network the
// next start goes back to the plain order.
import type { Db } from '../../db/database'
import { socksReach } from '../../http/socks'
import type { HelperProcess } from '../torrent/process'

/** First start downloads Tor's directory (a few MB); later starts reuse the cached copy. */
export const BOOTSTRAP_TIMEOUT_MS = 90_000
/**
 * Through a bridge the whole directory comes over one slower path (snowflake: a volunteer's
 * browser). Measured 2026-10-22 from an empty cache through obfs4 behind a VPN: 125 s.
 */
export const BRIDGE_BOOTSTRAP_TIMEOUT_MS = 180_000
/** How long a started Tor gets to open a connection to an onion address (obfs4 measured: 71 s). */
export const PROBE_TIMEOUT_MS = 120_000
/** One connection attempt of the probe; a stuck attempt must leave time for another. */
const PROBE_ATTEMPT_MS = 45_000
/** Pause between two rounds of the probe. */
const PROBE_RETRY_MS = 3_000
/** How long the helper gets to stop on its own once its input is closed. */
const STOP_GRACE_MS = 5_000
/** How long one way runs alone before the next way is started beside it. */
export const HEAD_START_MS = 20_000

/** How Tor reaches the network: straight to its relays, or through one kind of built-in bridge. */
export type TorWay = 'direct' | 'obfs4' | 'snowflake'
/** Tried in this order, after the way remembered from last time. */
export const TOR_WAYS: readonly TorWay[] = ['direct', 'obfs4', 'snowflake']

export interface TorLease {
  /** "127.0.0.1:<port>": SOCKS5, reaches .onion names and the host names the helper was started with (`--allow-host`). */
  socks: string
  release(): void
}

export interface Tor {
  /** Starts Tor if needed and waits until it is ready. Rejects when no way can start in time. */
  acquire(): Promise<TorLease>
}

/** Where the way that worked last time is kept. */
export interface TorWayMemory {
  load(): TorWay | null
  save(way: TorWay): void
  /** Drops the remembered way: the next start tries the plain order. */
  forget(): void
}

export interface TorOptions {
  /** Starts `babidiboo-torrent tor-proxy …` for `way`. Throws when the helper or the transport is missing. */
  launch: (way: TorWay) => HelperProcess
  /** The ways to try; all of TOR_WAYS by default. */
  ways?: readonly TorWay[]
  memory?: TorWayMemory
  /** Resolves when a started Tor (its SOCKS address) really reaches the network; see onionProbe. */
  probe?: (socks: string) => Promise<void>
  bootstrapTimeoutMs?: number
  bridgeBootstrapTimeoutMs?: number
  log?: (message: string) => void
}

interface Running {
  process: HelperProcess
  socks: string
}

const SOCKS_ADDRESS = /^127\.0\.0\.1:\d{1,5}$/

/** Waits for the helper's one line: {"socks":"127.0.0.1:<port>"} or {"error":"…"}. */
function start(launch: () => HelperProcess, timeoutMs: number): Promise<Running> {
  const { promise, resolve, reject } = Promise.withResolvers<Running>()
  let process: HelperProcess
  try {
    process = launch()
  } catch (error) {
    return Promise.reject(error instanceof Error ? error : new Error(String(error)))
  }
  let settled = false
  const fail = (message: string): void => {
    if (settled) return
    settled = true
    clearTimeout(timer)
    process.kill()
    reject(new Error(message))
  }
  const timer = setTimeout(() => fail(`Tor did not start within ${Math.round(timeoutMs / 1000)} s`), timeoutMs)
  process.onExit((reason) => fail(`Tor stopped while starting (${reason})`))
  process.onLine((line) => {
    if (settled) return
    let answer: { socks?: unknown; error?: unknown }
    try {
      answer = JSON.parse(line) as typeof answer
    } catch {
      return
    }
    if (typeof answer.error === 'string') return fail(`Tor could not start: ${answer.error}`)
    if (typeof answer.socks === 'string' && SOCKS_ADDRESS.test(answer.socks)) {
      settled = true
      clearTimeout(timer)
      resolve({ process, socks: answer.socks })
    }
  })
  return promise
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createTor(options: TorOptions): Tor {
  const ways = options.ways ?? TOR_WAYS
  const log = options.log ?? ((message: string) => console.info(`[tor] ${message}`))
  let starting: Promise<Running> | null = null
  let users = 0

  /** One way: started, then probed. Rejects (and stops the helper) when it reaches no onion. */
  async function tryWay(way: TorWay, live: HelperProcess[]): Promise<Running> {
    const timeoutMs =
      way === 'direct' ? (options.bootstrapTimeoutMs ?? BOOTSTRAP_TIMEOUT_MS) : (options.bridgeBootstrapTimeoutMs ?? BRIDGE_BOOTSTRAP_TIMEOUT_MS)
    const running = await start(() => {
      const process = options.launch(way)
      live.push(process)
      return process
    }, timeoutMs)
    if (options.probe) {
      try {
        await options.probe(running.socks)
      } catch (error) {
        running.process.kill()
        throw new Error(`Tor started but reached no onion address (${reason(error)})`)
      }
    }
    return running
  }

  /**
   * The remembered way first, then the others in order: each next way starts when the ones before
   * it have failed or after HEAD_START_MS, whichever comes first. The first way to reach an onion
   * wins and the others are stopped.
   */
  function startSomeWay(): Promise<Running> {
    const remembered = options.memory?.load() ?? null
    const order = remembered && ways.includes(remembered) ? [remembered, ...ways.filter((w) => w !== remembered)] : [...ways]
    const failures: string[] = []
    const live: HelperProcess[] = []
    const { promise, resolve, reject } = Promise.withResolvers<Running>()
    let next = 0
    let pending = 0
    let settled = false
    let headStart: NodeJS.Timeout | undefined

    const launchNext = (): void => {
      clearTimeout(headStart)
      if (settled || next >= order.length) return
      const way = order[next++]!
      pending++
      tryWay(way, live).then(
        (running) => {
          pending--
          if (settled) return running.process.kill()
          settled = true
          clearTimeout(headStart)
          for (const process of live) if (process !== running.process) process.kill()
          if (way !== remembered) options.memory?.save(way)
          if (way !== 'direct' || failures.length > 0) log(`started ${way === 'direct' ? 'directly' : `through the built-in ${way} bridges`}`)
          resolve(running)
        },
        (error: unknown) => {
          pending--
          if (settled) return
          if (way === remembered) {
            options.memory?.forget()
            log(`forgot the remembered way ${way}`)
          }
          if (order.length === 1) {
            settled = true
            return reject(error instanceof Error ? error : new Error(String(error)))
          }
          failures.push(`${way}: ${reason(error)}`)
          log(`could not start ${way === 'direct' ? 'directly' : `through ${way} bridges`} (${reason(error)})`)
          if (next < order.length) return launchNext()
          if (pending === 0) {
            settled = true
            reject(new Error(failures.join('; ')))
          }
        }
      )
      if (next < order.length) headStart = setTimeout(launchNext, HEAD_START_MS)
    }
    launchNext()
    return promise
  }

  return {
    async acquire() {
      users++
      const attempt = (starting ??= startSomeWay().then((running) => {
        // A helper that dies later is started afresh by the next acquire.
        running.process.onExit(() => {
          if (starting === attempt) starting = null
        })
        return running
      }))
      let running: Running
      try {
        running = await attempt
      } catch (error) {
        users--
        if (starting === attempt) starting = null
        throw error
      }
      let released = false
      return {
        socks: running.socks,
        release() {
          if (released) return
          released = true
          users--
          if (users > 0 || starting !== attempt) return
          starting = null
          running.process.closeInput()
          setTimeout(() => running.process.kill(), STOP_GRACE_MS).unref()
        }
      }
    }
  }
}

/**
 * The helper's `--allow-host` arguments for the builds web addresses and the hosts they redirect
 * to: the only names besides `.onion` that its Tor reaches, through an exit relay. Host names only,
 * lower case, each once.
 */
export function allowHostArgs(webs: readonly string[], redirectHosts: readonly string[] = []): string[] {
  const hosts = [...webs.map((web) => new URL(web).hostname), ...redirectHosts].map((host) => host.toLowerCase())
  return [...new Set(hosts)].flatMap((host) => ['--allow-host', host])
}

/**
 * A probe that passes when Tor opens a connection to any of `onions()` (onion addresses, or web
 * addresses reached through an exit relay when no onion is known). Right after a start through
 * bridges Tor may refuse for a few seconds (it is still fetching the bridges' own descriptors), so
 * the onions are tried in turn, again and again, until `timeoutMs` has passed.
 */
export function onionProbe(
  onions: () => readonly string[],
  reach: (socks: string, url: string, timeoutMs: number) => Promise<void> = socksReach,
  timeoutMs = PROBE_TIMEOUT_MS
): (socks: string) => Promise<void> {
  return async (socks) => {
    const list = onions()
    const deadline = Date.now() + timeoutMs
    const failures = new Map<string, string>()
    while (list.length > 0) {
      for (const onion of list) {
        const left = deadline - Date.now()
        if (left <= 0) throw new Error([...failures].map(([host, why]) => `${host}…: ${why}`).join('; '))
        try {
          return await reach(socks, onion, Math.min(left, PROBE_ATTEMPT_MS))
        } catch (error) {
          failures.set(new URL(onion).hostname.slice(0, 8), reason(error))
        }
      }
      await new Promise((resolve) => setTimeout(resolve, PROBE_RETRY_MS))
    }
  }
}

const isWay = (value: unknown): value is TorWay => typeof value === 'string' && (TOR_WAYS as readonly string[]).includes(value)

/** The remembered way, in the app's key-value table. */
export function kvTorWayMemory(db: Db): TorWayMemory {
  const read = db.prepare("SELECT value FROM kv WHERE namespace = 'tor' AND key = 'way'")
  const write = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('tor', 'way', ?, ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
  const remove = db.prepare("DELETE FROM kv WHERE namespace = 'tor' AND key = 'way'")
  return {
    load: () => {
      const value = (read.get() as { value: string } | undefined)?.value
      return isWay(value) ? value : null
    },
    save: (way) => void write.run(way, new Date().toISOString()),
    forget: () => void remove.run()
  }
}
