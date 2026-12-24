// Self-healing (SPEC: Indexers). Pure rules on top, one small table store below.
//
// A "round" is one attempt to reach a site: its addresses are tried in order until one answers.
// A round where none answers is a failure. Three failed rounds in a row switch the site off for a
// cool-down; the next search after the cool-down is the re-probe. A probe that fails doubles the
// cool-down (up to six hours); one that works resets everything.
//
// Which address to ask first is the app's job, never the person's. Each address keeps a short
// record (how fast it answers, whether it sat behind a Cloudflare check, whether it failed) and
// the order follows from it: clean and fast first, a check behind it worse (a person has to tick
// again on every address), failing ones last. See addressesToTry.
import type { Db } from '../../db/database'

export const FAILED_ROUNDS_BEFORE_DISABLE = 3
export const BASE_COOLDOWN_MS = 15 * 60_000
export const MAX_COOLDOWN_MS = 6 * 3_600_000

/** An address is "markedly slow" when it answers slower than twice the fastest and more than this much slower. */
export const SLOW_FACTOR = 2
export const SLOW_MARGIN_MS = 500
/** Weight of the newest answer time in an address's rolling average. */
export const MS_WEIGHT = 0.3
/** A non-preferred address is asked again (to see whether it recovered or got faster) at most this often... */
export const PROBE_EVERY_MS = 24 * 3_600_000
/** ...and a site spends at most one such probe in this time, whichever address it is. */
export const PROBE_GAP_MS = 3_600_000

/** What one address has shown. */
export interface AddressStat {
  /** Rolling average of the time one list page took to answer, ms; null = never answered. */
  ms: number | null
  /** The last time it answered, it was (or still is) behind a Cloudflare check. */
  challenged: boolean
  /** Rounds in a row it failed; 0 = it answered the last time it was asked. */
  failures: number
  /** ISO time it was last asked, answered or not. */
  triedAt: string | null
}

export interface Health {
  /** The address that answered last, kept while it stays a good choice. */
  workingUrl: string | null
  consecutiveFailures: number
  /** ISO time before which the site is skipped, or null. */
  disabledUntil: string | null
  lastOkAt: string | null
  lastError: string | null
  lastErrorAt: string | null
  /** Per address, keyed as listed in the definition (trailing slash). */
  addresses: Record<string, AddressStat>
}

export const freshHealth = (): Health => ({
  workingUrl: null,
  consecutiveFailures: 0,
  disabledUntil: null,
  lastOkAt: null,
  lastError: null,
  lastErrorAt: null,
  addresses: {}
})

const withSlash = (l: string): string => (l.endsWith('/') ? l : `${l}/`)

/**
 * 0 = answers cleanly, 1 = answers behind a check, 2 = never asked, 3 = failed the last time.
 * An address nothing is known about waits behind the ones that are known to work: it is only
 * looked at as a trial (see addressesToTry), so asking it can never open a check window.
 */
function tierOf(stat: AddressStat | undefined): 0 | 1 | 2 | 3 {
  if (!stat?.triedAt) return 2
  if (stat.failures > 0) return 3
  return stat.challenged ? 1 : 0
}

/** `slow` takes clearly longer than `fast`: more than SLOW_FACTOR times, and more than SLOW_MARGIN_MS longer. */
export const markedlySlower = (slow: number, fast: number): boolean => slow > Math.max(fast * SLOW_FACTOR, fast + SLOW_MARGIN_MS)

/**
 * The addresses in the order they should be asked, best first. The definition's listed order only
 * decides between addresses nothing is known about.
 * - Tier: clean answers, then answers behind a Cloudflare check, then addresses never asked, then
 *   addresses that failed last time.
 * - Within a tier: the fastest first; one without a time after the ones that have one.
 * - The address that answered last keeps its place, so the order does not flip on small differences,
 *   unless it is markedly slower than the fastest clean one. Behind a check it always keeps its
 *   place: another address would need a person to pass its check again.
 * An address that moved to legacylinks, or is no longer listed, is dropped.
 */
export function orderAddresses(links: readonly string[], health: Health): string[] {
  const current = [...new Set(links.map(withSlash))]
  const tier = (a: string): number => tierOf(health.addresses[a])
  const ms = (a: string): number | null => health.addresses[a]?.ms ?? null
  const byIndex = new Map(current.map((a, i) => [a, i]))
  const sorted = [...current].sort((a, b) => {
    const [x, y] = [ms(a), ms(b)]
    const fastest = x === null ? (y === null ? 0 : 1) : y === null ? -1 : x - y
    return tier(a) - tier(b) || fastest || byIndex.get(a)! - byIndex.get(b)!
  })
  const best = sorted[0]
  const kept = health.workingUrl && current.includes(health.workingUrl) ? health.workingUrl : null
  if (!best || !kept || kept === best || tier(kept) !== tier(best)) return sorted
  const [mine, fastest] = [ms(kept), ms(best)]
  if (tier(best) === 0 && mine !== null && fastest !== null && markedlySlower(mine, fastest)) return sorted
  return [kept, ...sorted.filter((a) => a !== kept)]
}

export interface AddressPlan {
  /** Addresses to ask in turn until one answers. */
  urls: string[]
  /** Set when urls[0] is a trial of a non-preferred address (the rest of urls is the fallback). */
  probe: string | null
}

/**
 * orderAddresses, plus at most one trial of an address that is not the preferred one: put first
 * when it has never been asked or was last asked a day ago, so a mirror that recovered or got faster
 * is noticed again. Only one trial per site per PROBE_GAP_MS, and none until the preferred address
 * has answered (or while it is failing: then every address is simply tried in turn).
 */
export function addressesToTry(links: readonly string[], health: Health, now: number): AddressPlan {
  const ordered = orderAddresses(links, health)
  const [preferred, ...others] = ordered
  if (!preferred || tierOf(health.addresses[preferred]) >= 2) return { urls: ordered, probe: null }
  const age = (a: string): number => {
    const at = health.addresses[a]?.triedAt
    return at ? now - Date.parse(at) : Infinity
  }
  if (others.some((a) => age(a) < PROBE_GAP_MS)) return { urls: ordered, probe: null }
  const probe = others.find((a) => age(a) >= PROBE_EVERY_MS)
  return probe ? { urls: [probe, ...ordered.filter((a) => a !== probe)], probe } : { urls: ordered, probe: null }
}

/** What happened when one address was asked in a round. `challenged`: a Cloudflare check was in the way. */
export type Trial = { url: string; failed?: true; challenged?: true; ms?: number }

/** Folds a round's trials into the per-address records (and forgets addresses the definition no longer lists). */
export function applyTrials(health: Health, links: readonly string[], trials: readonly Trial[], now: number): Health {
  const listed = new Set(links.map(withSlash))
  const addresses: Record<string, AddressStat> = Object.fromEntries(Object.entries(health.addresses).filter(([a]) => listed.has(a)))
  for (const t of trials) {
    const had = addresses[t.url] ?? { ms: null, challenged: false, failures: 0, triedAt: null }
    const triedAt = new Date(now).toISOString()
    if (t.failed) addresses[t.url] = { ...had, failures: had.failures + 1, triedAt }
    else {
      const ms = t.ms === undefined ? had.ms : had.ms === null ? t.ms : Math.round(had.ms * (1 - MS_WEIGHT) + t.ms * MS_WEIGHT)
      // A check answered without a time leaves the address neither failed nor timed; a later answer clears the flag.
      addresses[t.url] = { ms, challenged: t.challenged === true, failures: t.challenged && t.ms === undefined ? had.failures : 0, triedAt }
    }
  }
  return { ...health, addresses }
}

/**
 * The address to remember as working after `answered` gave the answer. A trial of a non-preferred
 * address only takes over when the order would now put it first; otherwise the earlier one stays.
 */
export function workingAfter(health: Health, links: readonly string[], answered: string, wasProbe: boolean): string {
  if (!wasProbe || !health.workingUrl) return answered
  return orderAddresses(links, health)[0] === answered ? answered : health.workingUrl
}

export function isDisabled(health: Health, now: number): boolean {
  return health.disabledUntil !== null && Date.parse(health.disabledUntil) > now
}

export function cooldownMs(consecutiveFailures: number): number {
  const over = Math.max(0, consecutiveFailures - FAILED_ROUNDS_BEFORE_DISABLE)
  return Math.min(BASE_COOLDOWN_MS * 2 ** over, MAX_COOLDOWN_MS)
}

export function recordSuccess(health: Health, url: string, now: number): Health {
  return { ...health, workingUrl: url, consecutiveFailures: 0, disabledUntil: null, lastOkAt: new Date(now).toISOString() }
}

export function recordFailure(health: Health, error: string, now: number): Health {
  const consecutiveFailures = health.consecutiveFailures + 1
  return {
    ...health,
    consecutiveFailures,
    disabledUntil: consecutiveFailures >= FAILED_ROUNDS_BEFORE_DISABLE ? new Date(now + cooldownMs(consecutiveFailures)).toISOString() : null,
    lastError: error,
    lastErrorAt: new Date(now).toISOString()
  }
}

interface Row {
  working_url: string | null
  consecutive_failures: number
  disabled_until: string | null
  last_ok_at: string | null
  last_error: string | null
  last_error_at: string | null
  address_stats: string
}

function parseStats(text: string): Record<string, AddressStat> {
  try {
    const parsed: unknown = JSON.parse(text)
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, AddressStat>) : {}
  } catch {
    return {}
  }
}

export interface HealthStore {
  get(definitionId: string): Health
  save(definitionId: string, health: Health): void
}

export function createHealthStore(db: Db): HealthStore {
  const select = db.prepare('SELECT * FROM indexer_health WHERE definition_id = ?')
  const upsert = db.prepare(
    `INSERT INTO indexer_health (definition_id, working_url, consecutive_failures, disabled_until, last_ok_at, last_error, last_error_at, address_stats)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (definition_id) DO UPDATE SET working_url = excluded.working_url, consecutive_failures = excluded.consecutive_failures,
       disabled_until = excluded.disabled_until, last_ok_at = excluded.last_ok_at, last_error = excluded.last_error, last_error_at = excluded.last_error_at,
       address_stats = excluded.address_stats`
  )
  return {
    get(id) {
      const row = select.get(id) as Row | undefined
      if (!row) return freshHealth()
      return {
        workingUrl: row.working_url,
        consecutiveFailures: row.consecutive_failures,
        disabledUntil: row.disabled_until,
        lastOkAt: row.last_ok_at,
        lastError: row.last_error,
        lastErrorAt: row.last_error_at,
        addresses: parseStats(row.address_stats)
      }
    },
    save(id, h) {
      upsert.run(id, h.workingUrl, h.consecutiveFailures, h.disabledUntil, h.lastOkAt, h.lastError, h.lastErrorAt, JSON.stringify(h.addresses))
    }
  }
}
