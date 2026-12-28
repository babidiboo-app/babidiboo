// The two feeds (SPEC: Indexers): Prowlarr's definition feed and our recommended-sites file.
// Last fetched copies live in the `feeds` table; the copy bundled in the app answers whenever a
// feed has never been fetched or cannot be reached. Reads never touch the network.
import { z } from 'zod'
import { AppError } from '@shared/errors'
import type { CatalogEntry, ContentKind, RecommendedSites } from '@shared/types'
import type { Db } from '../../db/database'
import type { PoliteClient } from '../../http/polite'
import type { BuildsSource } from '../builds/source'
import { bundledCatalog, bundledDefinition, bundledRecommended } from './bundled'
import { parseDefinition, type Definition } from './cardigann/definition'
import { catalogFromIndex, type IndexEntry } from './catalog'

export const PROWLARR_FEED = 'https://indexers.prowlarr.com/master/12'
/** Our recommended-sites file, in the builds folder next to the update feeds (services/builds: onion first, then web). */
export const RECOMMENDED_FILE = 'recommended.json'

/**
 * Seconds between two requests to one site, where we know better than the definition's number.
 * Prowlarr's 3 s for 1337x was a default carried over from an import: a search needs a list page
 * and a few details pages, and at 3 s apart that is more than the search's time. 1 s stays polite
 * (one request at a time, never parallel). The live feed carries the same 3 s, so the override
 * lives here, over both the feed copy and the bundled one.
 */
export const REQUEST_DELAY_SECONDS: Readonly<Record<string, number>> = { '1337x': 1 }

const paced = (def: Definition): Definition => {
  const seconds = REQUEST_DELAY_SECONDS[def.id]
  return seconds === undefined ? def : { ...def, requestDelay: seconds }
}

const INDEX = 'prowlarr:index'
const RECOMMENDED = 'recommended'
const defName = (id: string): string => `prowlarr:def:${id}`

interface FeedRow {
  fetchedAt: string
  etag: string | null
  body: string
}

export interface RefreshReport {
  updated: string[]
  failed: string[]
}

export interface Feeds {
  recommended(): RecommendedSites
  catalog(): CatalogEntry[]
  /** The definition of a site, or null when neither the feed copy nor the bundled copy has it. */
  definition(id: string): Definition | null
  /** Downloads whatever changed: the index, our file, and the definitions of `siteIds`. Never throws. */
  refresh(siteIds: readonly string[]): Promise<RefreshReport>
}

export interface FeedsDeps {
  db: Db
  /** Prowlarr's feed. */
  http: PoliteClient
  /** Our recommended-sites file. */
  builds: BuildsSource
  now?: () => number
}

const CONTENT_KINDS: readonly ContentKind[] = ['anime']

/**
 * The shape every version relies on. `contents` may be absent (files published before release 0.1.12);
 * when there, every entry names its kind and lists its sites. Versions before 0.1.12 only look at
 * `sites` and `languages`, so they take a file with `contents` too. `backups` came with 0.1.45, the same way.
 */
const recommendedShape = z.object({
  sites: z.array(z.unknown()),
  languages: z.array(z.unknown()),
  contents: z.array(z.object({ kind: z.string(), sites: z.array(z.object({ id: z.string(), name: z.string() })) })).optional(),
  backups: z.array(z.object({ id: z.string(), name: z.string(), media: z.array(z.string()) })).optional()
})

const isRecommended = (value: unknown): value is RecommendedSites => recommendedShape.safeParse(value).success

export function createFeeds({ db, http, builds, now = Date.now }: FeedsDeps): Feeds {
  const select = db.prepare('SELECT fetched_at, etag, body FROM feeds WHERE name = ?')
  const upsert = db.prepare(
    `INSERT INTO feeds (name, fetched_at, etag, body) VALUES (?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET fetched_at = excluded.fetched_at, etag = excluded.etag, body = excluded.body`
  )
  const touch = db.prepare('UPDATE feeds SET fetched_at = ? WHERE name = ?')

  function read(name: string): FeedRow | null {
    const row = select.get(name) as { fetched_at: string; etag: string | null; body: Uint8Array } | undefined
    return row ? { fetchedAt: row.fetched_at, etag: row.etag, body: new TextDecoder().decode(row.body) } : null
  }
  const write = (name: string, body: string, etag: string | null): void => {
    upsert.run(name, new Date(now()).toISOString(), etag, new TextEncoder().encode(body))
  }

  function indexEntries(): IndexEntry[] | null {
    const row = read(INDEX)
    if (!row) return null
    try {
      const parsed: unknown = JSON.parse(row.body)
      return Array.isArray(parsed) ? parsed : null
    } catch {
      return null
    }
  }

  /** GET with If-None-Match through `client`. null = unchanged since `known`. */
  async function fetchText(url: string, known: FeedRow | null, client: PoliteClient = http): Promise<{ body: string; etag: string | null } | null> {
    const res = await client.request({ url, headers: known?.etag ? { 'if-none-match': known.etag } : {} })
    if (res.status === 304) return null
    if (res.status < 200 || res.status >= 300) throw new AppError('NETWORK', `HTTP ${res.status} from ${new URL(url).host}`)
    return { body: new TextDecoder().decode(res.body), etag: res.headers.etag ?? null }
  }

  return {
    recommended() {
      const row = read(RECOMMENDED)
      if (row) {
        try {
          const parsed: unknown = JSON.parse(row.body)
          if (isRecommended(parsed)) {
            // A file published before 0.1.12 says nothing about content sites (it is what an updated copy still
            // holds at its first start): this version's own list stands in. Kinds a later file may add that this
            // version cannot recognise in a title are left out: their sites are never asked.
            const contents = parsed.contents ?? bundledRecommended.contents ?? []
            const backups = parsed.backups ?? bundledRecommended.backups ?? []
            return { ...parsed, contents: contents.filter((c) => CONTENT_KINDS.includes(c.kind)), backups }
          }
        } catch {
          // a damaged stored copy: use the bundled one
        }
      }
      return bundledRecommended
    },

    catalog() {
      const entries = indexEntries()
      const fromFeed = entries ? catalogFromIndex(entries) : []
      return fromFeed.length > 0 ? fromFeed : bundledCatalog
    },

    definition(id) {
      const stored = read(defName(id))
      if (stored) {
        try {
          return paced(parseDefinition(stored.body))
        } catch {
          // a damaged stored copy: fall through to the bundled one
        }
      }
      const bundled = bundledDefinition(id)
      return bundled ? paced(parseDefinition(bundled)) : null
    },

    async refresh(siteIds) {
      const report: RefreshReport = { updated: [], failed: [] }
      const attempt = async (label: string, job: () => Promise<boolean>): Promise<void> => {
        try {
          if (await job()) report.updated.push(label)
        } catch {
          report.failed.push(label)
        }
      }

      await attempt(INDEX, async () => {
        const known = read(INDEX)
        const got = await fetchText(PROWLARR_FEED, known)
        if (!got) {
          touch.run(new Date(now()).toISOString(), INDEX)
          return false
        }
        if (!Array.isArray(JSON.parse(got.body))) throw new AppError('NETWORK', 'The definition index is not a list')
        write(INDEX, got.body, got.etag)
        return true
      })

      await attempt(RECOMMENDED, async () => {
        const known = read(RECOMMENDED)
        // Checked inside the route, so a bad answer over Tor still gets the web address's copy.
        const got = await builds.run('recommended sites', async (route) => {
          const answer = await fetchText(`${route.base}/${RECOMMENDED_FILE}`, known, route.http)
          if (answer && !isRecommended(JSON.parse(answer.body))) throw new AppError('NETWORK', 'The recommended-sites file has an unexpected shape')
          return answer
        })
        if (!got) {
          touch.run(new Date(now()).toISOString(), RECOMMENDED)
          return false
        }
        write(RECOMMENDED, got.body, got.etag)
        return true
      })

      const index = indexEntries() ?? []
      for (const id of siteIds) {
        const entry = index.find((e) => e.id === id)
        if (!entry) continue
        await attempt(defName(id), async () => {
          const known = read(defName(id))
          // The index carries a checksum per definition: unchanged means nothing to download.
          if (known && entry.sha && known.etag === entry.sha) return false
          const got = await fetchText(`${PROWLARR_FEED}/${entry.file ?? id}`, null)
          if (!got) return false
          parseDefinition(got.body)
          write(defName(id), got.body, entry.sha ?? null)
          return true
        })
      }
      return report
    }
  }
}
