// The list of known VPN and hosting address ranges: downloaded at most once a day, kept on disk,
// and used from the disk copy when the download fails (offline). The check itself never sends the
// user's address anywhere: the ranges come down, the matching happens here (cidr.ts).
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PoliteClient } from '../../http/polite'
import { buildRanges, type RangeSet } from './cidr'

/**
 * X4BNet/lists_vpn (MIT): rebuilt regularly from provider ASNs and netblocks. Its VPN list is IPv4 only
 * and misses providers that rent hosting ranges (Mullvad's 138.199.8.0/21 is only in the datacenter
 * list), so the datacenter lists (IPv4 and IPv6) are read as well.
 */
export const RANGE_SOURCES = [
  { name: 'vpn-ipv4.txt', url: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/vpn/ipv4.txt' },
  { name: 'datacenter-ipv4.txt', url: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv4.txt' },
  { name: 'datacenter-ipv6.txt', url: 'https://raw.githubusercontent.com/X4BNet/lists_vpn/main/output/datacenter/ipv6.txt' }
] as const

export const REFRESH_EVERY_MS = 24 * 60 * 60 * 1000
/** After a failed download, wait this long before asking again. */
export const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000

export interface RangeListOptions {
  http: PoliteClient
  /** Where the copies live (inside the app's data folder). */
  dir: string
  now?: () => number
  log?: (message: string, error?: unknown) => void
}

export interface RangeList {
  /** The ranges from the newest copy; null when there is no copy and none could be downloaded. */
  ranges(): Promise<RangeSet | null>
}

const META = 'fetched-at.json'

export function createRangeList({ http, dir, now = Date.now, log = () => undefined }: RangeListOptions): RangeList {
  let loaded: { fetchedAt: number; set: RangeSet } | null = null
  let failedAt: number | null = null
  let working: Promise<RangeSet | null> | null = null

  async function readCopy(): Promise<{ fetchedAt: number; set: RangeSet } | null> {
    try {
      const meta = JSON.parse(await readFile(join(dir, META), 'utf8')) as { fetchedAt?: unknown }
      if (typeof meta.fetchedAt !== 'number') return null
      const texts = await Promise.all(RANGE_SOURCES.map((s) => readFile(join(dir, s.name), 'utf8')))
      return { fetchedAt: meta.fetchedAt, set: buildRanges(texts) }
    } catch {
      return null
    }
  }

  /** One list after the other, never in parallel; all of them or nothing, so the copy stays whole. */
  async function download(): Promise<{ fetchedAt: number; set: RangeSet }> {
    const texts: string[] = []
    for (const source of RANGE_SOURCES) texts.push(await http.text({ url: source.url, timeoutMs: 60_000 }))
    const fetchedAt = now()
    await mkdir(dir, { recursive: true })
    for (const [i, source] of RANGE_SOURCES.entries()) {
      const target = join(dir, source.name)
      await writeFile(`${target}.tmp`, texts[i]!)
      await rename(`${target}.tmp`, target)
    }
    // The stamp goes last: a copy is "fresh" only once every list is in place.
    await writeFile(join(dir, `${META}.tmp`), JSON.stringify({ fetchedAt }))
    await rename(join(dir, `${META}.tmp`), join(dir, META))
    return { fetchedAt, set: buildRanges(texts) }
  }

  async function load(): Promise<RangeSet | null> {
    loaded ??= await readCopy()
    const due = loaded === null || now() - loaded.fetchedAt >= REFRESH_EVERY_MS
    const waiting = failedAt !== null && now() - failedAt < RETRY_AFTER_FAILURE_MS
    if (due && !waiting) {
      try {
        loaded = await download()
        failedAt = null
      } catch (error) {
        failedAt = now()
        log('could not refresh the VPN address list; using the copy on disk', error)
      }
    }
    return loaded?.set ?? null
  }

  return {
    ranges() {
      working ??= load().finally(() => {
        working = null
      })
      return working
    }
  }
}
