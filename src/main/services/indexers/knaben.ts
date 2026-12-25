// Knaben (knaben.org) has a JSON API of its own and is not in Prowlarr's feed, so it is read here
// rather than through a definition. One POST per search.
import type { CatalogEntry } from '@shared/types'
import type { PoliteClient } from '../../http/polite'
import type { IndexerQuery, RawRelease } from '.'
import { infohashOf } from './cardigann/execute'

export const KNABEN_API = 'https://api.knaben.org/v1'
export const KNABEN_ID = 'knaben'

/** Knaben as the picker lists it: it is not in Prowlarr's feed, so the catalogue gets it from here. */
export const KNABEN_ENTRY: CatalogEntry = {
  id: KNABEN_ID,
  name: 'Knaben',
  description: 'Knaben is a Public search engine that looks through many torrent sites at once',
  language: 'en-US',
  privacy: 'public',
  media: ['movie', 'tv', 'music', 'book'],
  fields: []
}

// Top-level Knaben categories.
const CATEGORY: Record<IndexerQuery['media'], number> = { music: 1000000, audiobook: 1003000, tv: 2000000, movie: 3000000, book: 9000000 }
// One page only, so the page must hold the best-seeded copies: newest first fills it with other
// shows' latest episodes ("The Bear S01" matches 442 torrents, the season packs are not the newest 50).
const PAGE_SIZE = 50

interface KnabenHit {
  title: string
  hash?: string | null
  magnetUrl?: string | null
  link?: string | null
  bytes?: number | null
  seeders?: number | null
  peers?: number | null
  date?: string | null
}

interface KnabenAnswer {
  hits?: KnabenHit[]
}

/** Knaben writes some dates without a zone; those are Central European time. */
function isoDate(date: string | null | undefined): string | null {
  if (!date) return null
  const zoned = /(Z|[+-]\d{2}:?\d{2})$/i.test(date) ? date : `${date}+01:00`
  const time = Date.parse(zoned)
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

export async function searchKnaben(http: PoliteClient, query: IndexerQuery, siteName = 'Knaben'): Promise<RawRelease[]> {
  const answer = await http.json<KnabenAnswer>({
    url: KNABEN_API,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      order_by: 'seeders',
      order_direction: 'desc',
      from: 0,
      size: PAGE_SIZE,
      hide_unsafe: true,
      search_type: '100%',
      search_field: 'title',
      query: query.text,
      categories: [CATEGORY[query.media]]
    })
  })
  const out: RawRelease[] = []
  for (const hit of answer.hits ?? []) {
    if (!hit.title || !hit.seeders || hit.seeders <= 0) continue
    const infohash = infohashOf(hit.hash, hit.magnetUrl ?? null)
    const magnet = hit.magnetUrl || null
    const torrentUrl = hit.link || null
    if (!infohash && !magnet && !torrentUrl) continue
    out.push({
      title: hit.title,
      site: siteName,
      definitionId: KNABEN_ID,
      private: false,
      sizeBytes: hit.bytes ?? null,
      seeders: hit.seeders,
      leechers: hit.peers ?? null,
      magnet,
      torrentUrl,
      infohash,
      publishedAt: isoDate(hit.date)
    })
  }
  return out
}
