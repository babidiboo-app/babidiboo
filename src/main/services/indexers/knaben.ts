// Knaben (knaben.org) has a JSON API of its own and is not in Prowlarr's feed, so it is read here
// rather than through a definition. One POST per search.
import { decodeHTML } from 'entities'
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

// Knaben categories, each with the ones below it that hold what we want: many copies from The Pirate Bay carry
// only those (a film is "Movies / HD", without "Movies"), and asking for the top one alone leaves them out.
const CATEGORIES: Record<IndexerQuery['media'], number[]> = {
  music: [1000000, 1001000, 1002000], // MP3, lossless
  audiobook: [1003000],
  tv: [2000000, 2001000, 2003000], // HD, UHD
  movie: [3000000, 3001000, 3003000, 3004000], // HD, UHD, DVD
  book: [9000000, 9001000, 9002000] // ebooks, comics
}
// One page only, so the page must hold the best-seeded copies: newest first fills it with other
// shows' latest episodes ("The Bear S01" matches 442 torrents, the season packs are not the newest 100).
const PAGE_SIZE = 100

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

/** Names come as the sites wrote them, some with HTML entities or escaped quotes ("T01 &agrave; T72", "L\\'incal"). */
const readable = (title: string): string => decodeHTML(title).replace(/\\(?=['"])/g, '')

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
      categories: CATEGORIES[query.media]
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
      title: readable(hit.title),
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
