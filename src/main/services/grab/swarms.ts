// How many people really share a copy, asked from public trackers through Tor (SPEC: Real sharers).
// Sites announce their own number, and some inflate it. Tor is the only route: a tracker never sees
// the user's address, whichever way they download.
import { setTimeout as delay } from 'node:timers/promises'
import type { Transport } from '../../http/polite'
import type { Tor } from '../builds/tor'
import type { RawRelease } from '../indexers'

/** Knows far more copies than the others: without its answer no number is lowered. */
const MAIN_TRACKER = 'tracker.opentrackr.org:1337'
/** Public trackers that answer a count over plain HTTP and let Tor in (measured 2026-12-28). */
const TRACKERS = [MAIN_TRACKER, 'tracker.dler.org:6969', 'tracker.tryhackx.org:6969']
/** Their host names, for the Tor helper's list of allowed hosts. */
export const TRACKER_HOSTS: readonly string[] = TRACKERS.map((t) => t.slice(0, t.lastIndexOf(':')))

/** Trackers answer for about 74 copies per request and drop the rest silently. */
const PER_REQUEST = 50
/** The most announced copies are asked about; the rest keep their number. */
const MAX_ASKED = 200
/** Below this a gap proves nothing: the trackers miss some sharers of small copies. */
const ANNOUNCED_FROM = 20
/** A number is replaced only when the real one is under this share of it. */
const FAR_BELOW = 1 / 3
/** The most a search waits for the counts once its sites have answered. */
const WAIT_MS = 4_000
const REQUEST_TIMEOUT_MS = 15_000
/** A Tor start older than this is on a network that slows or blocks it: searches stop waiting for it. */
const SLOW_START_MS = 30_000
/** After a failed start, how long before Tor is tried again. */
const RETRY_AFTER_MS = 10 * 60_000
/** Tor stays up this long after the last search, so the next one finds it ready. */
const KEEP_TOR_MS = 3 * 60_000
const REMEMBER_MS = 10 * 60_000
/** Lowered copies named in one log line. */
const LOGGED = 8

export interface Swarms {
  /** Starts Tor ahead of the counts, while the sites are still answering. */
  warm(): void
  /** The same copies, those announced far above their real count carrying the real one. Never rejects. */
  correct(releases: RawRelease[]): Promise<RawRelease[]>
}

/** Sharers per infohash in a tracker's scrape answer. Bencoded with raw bytes, so read as latin1: one character per byte. */
export function parseScrape(body: Uint8Array): Map<string, number> {
  const text = Buffer.from(body).toString('latin1')
  const counts = new Map<string, number>()
  const start = text.indexOf('5:filesd')
  if (start < 0) return counts
  let at = start + '5:filesd'.length
  while (text.startsWith('20:', at)) {
    const hash = Buffer.from(text.slice(at + 3, at + 23), 'latin1').toString('hex')
    const entry = /^d((?:\d+:[a-z_ ]+i-?\d+e)*)e/.exec(text.slice(at + 23, at + 223))
    if (!entry) break
    const complete = /8:completei(\d+)e/.exec(entry[1]!)
    if (complete) counts.set(hash, Number(complete[1]))
    at += 23 + entry[0].length
  }
  return counts
}

/** Private copies are never asked about, nor those whose link names only other trackers: ours would not know them. */
function askable(r: RawRelease): string | null {
  const hash = r.infohash?.toLowerCase()
  if (r.private || !hash || !/^[0-9a-f]{40}$/.test(hash) || (r.seeders ?? 0) < ANNOUNCED_FROM) return null
  const named = r.magnet?.startsWith('magnet:?') ? new URLSearchParams(r.magnet.slice('magnet:?'.length)).getAll('tr') : []
  if (named.length > 0 && !named.some((tracker) => TRACKER_HOSTS.some((host) => tracker.includes(host)))) return null
  return hash
}

const scrapeUrl = (tracker: string, hashes: readonly string[]): string =>
  `http://${tracker}/scrape?${hashes.map((h) => `info_hash=${h.replace(/../g, '%$&')}`).join('&')}`

/** Our hold on the app's Tor, from the moment it is asked to start. */
interface Lease {
  socks: Promise<string>
  ready: boolean
  startedAt: number
  release(): void
}

export function createSwarms(deps: { tor: Tor; transport: (socks: string) => Transport; now?: () => number }): Swarms {
  const now = deps.now ?? Date.now
  const known = new Map<string, { real: number; at: number }>()
  let lease: Lease | null = null
  let idle: NodeJS.Timeout | undefined
  let failedAt = -Infinity

  const drop = (): void => {
    clearTimeout(idle)
    lease?.release()
    lease = null
  }

  /** Tor's proxy address, starting it if needed; null while a recent start failed. */
  const proxy = (): Lease | null => {
    if (now() - failedAt < RETRY_AFTER_MS) return null
    clearTimeout(idle)
    idle = setTimeout(drop, KEEP_TOR_MS)
    idle.unref()
    if (lease) return lease
    const starting = deps.tor.acquire()
    const mine: Lease = {
      socks: starting.then((l) => l.socks),
      ready: false,
      startedAt: now(),
      release: () => void starting.then((l) => l.release(), () => {})
    }
    mine.socks.then(
      () => (mine.ready = true),
      () => {
        failedAt = now()
        if (lease === mine) lease = null
      }
    )
    lease = mine
    return mine
  }

  /** False when no tracker answered at all. */
  const askBatch = async (transport: Transport, hashes: readonly string[]): Promise<boolean> => {
    const answers = await Promise.all(
      TRACKERS.map(async (tracker) => {
        try {
          const answer = await transport({ url: scrapeUrl(tracker, hashes), timeoutMs: REQUEST_TIMEOUT_MS })
          // An answer that is not a count (an error page, a refusal) is silence, not zero.
          if (answer.status !== 200 || !Buffer.from(answer.body).includes('5:files')) return null
          return parseScrape(answer.body)
        } catch {
          return null
        }
      })
    )
    const [main] = answers
    if (!main) return answers.some((a) => a !== null)
    // A copy a tracker leaves out is one it has never heard of: nobody shares it there.
    for (const hash of hashes) known.set(hash, { real: Math.max(...answers.map((a) => a?.get(hash) ?? 0)), at: now() })
    return true
  }

  return {
    warm() {
      proxy()
    },
    async correct(releases) {
      for (const [hash, k] of known) if (now() - k.at > REMEMBER_MS) known.delete(hash)
      const asked = releases
        .flatMap((r) => {
          const hash = askable(r)
          return hash && !known.has(hash) ? [{ hash, seeders: r.seeders ?? 0 }] : []
        })
        .sort((a, b) => b.seeders - a.seeders)
        .slice(0, MAX_ASKED)
        .map((r) => r.hash)
      const tor = asked.length > 0 ? proxy() : null
      if (tor) {
        const count = async (): Promise<void> => {
          const transport = deps.transport(await tor.socks)
          const batches: string[][] = []
          for (let i = 0; i < asked.length; i += PER_REQUEST) batches.push(asked.slice(i, i + PER_REQUEST))
          const heard = await Promise.all(batches.map((batch) => askBatch(transport, batch)))
          // Total silence may be a Tor that died: the next search starts afresh.
          if (!heard.includes(true) && lease === tor) drop()
        }
        // Counts that come too late for this search still serve the next one.
        const from = now()
        const counting = count().catch(() => {})
        if (tor.ready || now() - tor.startedAt < SLOW_START_MS) await Promise.race([counting, delay(WAIT_MS, undefined, { ref: false })])
        const counted = asked.filter((hash) => known.has(hash)).length
        console.log(`[grab] real sharers: ${counted} of ${asked.length} copies counted in ${now() - from} ms`)
      }
      const lowered: string[] = []
      const out = releases.map((r) => {
        const hash = askable(r)
        const real = hash ? known.get(hash)?.real : undefined
        if (real === undefined || real >= r.seeders! * FAR_BELOW) return r
        lowered.push(`"${r.title}" from ${r.site} (${r.seeders} announced, ${real} real)`)
        return { ...r, seeders: real }
      })
      if (lowered.length > 0) console.log(`[grab] sharers lowered on ${lowered.length}: ${lowered.slice(0, LOGGED).join(', ')}`)
      return out
    }
  }
}
