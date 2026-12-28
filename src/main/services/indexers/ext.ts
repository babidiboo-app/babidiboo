// ExT (ext.to) gathers the copies of many trackers and is not in Prowlarr's feed, so its pages are read here
// rather than through a definition. A search is one list page, then one signed request per magnet link; the site
// allows few of those, so only the best copies get one and every link is kept.
import { createHash } from 'node:crypto'
import * as cheerio from 'cheerio'
import { AppError } from '@shared/errors'
import type { CatalogEntry } from '@shared/types'
import type { IndexerQuery, RawRelease } from '.'
import { saysAudiobook } from '../books/audio'
import { infohashOf, parseSize, textWithSeasonTag } from './cardigann/execute'
import { cookieHeaderFrom } from './login'
import type { Sender } from './sender'

export const EXT_URL = 'https://ext.to/'
export const EXT_ID = 'ext'

/** ExT as the picker lists it. Its music is left out: how good those copies are was never measured. */
export const EXT_ENTRY: CatalogEntry = {
  id: EXT_ID,
  name: 'ExT',
  description: 'ExT is a Public torrent site that gathers the copies of many others',
  language: 'en-US',
  privacy: 'public',
  media: ['movie', 'tv', 'book'],
  fields: []
}

/** Magnet links asked for per search: about 30 in 4 minutes make the site refuse everything for a minute. */
export const LINKS_PER_SEARCH = 5

/** The site's own category filter. Anime sits in one of its own, films and series alike: those are sorted by the row's category. */
const CATEGORY: Partial<Record<IndexerQuery['media'], number>> = { movie: 1, tv: 2, book: 6, audiobook: 6 }

/**
 * Trackers whose sharer counts ExT shows far too high (measured 2026-12-28: 18 copies of 18). Their copies are
 * listed without a count, after the others.
 */
const UNRELIABLE_COUNTS = /\/(?:eztv|rutracker|yggtorrent)\.\w+$/

interface Row {
  id: string
  hash: string
  name: string
  title: string
  sizeBytes: number | null
  seeders: number | null
  leechers: number | null
  publishedAt: string | null
}

/** Whether a row's category ("Movies - Highres Movies", "Books - Audio books") holds what is asked for. */
function serves(category: string, title: string, query: IndexerQuery): boolean {
  const { media } = query
  if (/^Movies\b/.test(category)) return media === 'movie'
  if (/^TV\b/.test(category)) return media === 'tv'
  if (/^Anime\b/.test(category)) return media === 'tv' || (media === 'movie' && query.content?.includes('anime') === true)
  if (/^Books\b/.test(category)) return media === (/audio ?book/i.test(category) ? 'audiobook' : 'book')
  return /^Other\b/.test(category) && (media !== 'audiobook' || saysAudiobook(title))
}

const isoDate = (text: string | undefined): string | null => {
  // "17 October 2021": a day with no time zone
  const time = text ? Date.parse(`${text} UTC`) : NaN
  return Number.isNaN(time) ? null : new Date(time).toISOString()
}

/** The rows of a list page that hold what was asked and that somebody shares. */
export function readRows(html: string, query: IndexerQuery): Row[] {
  const $ = cheerio.load(html)
  const rows: Row[] = []
  $('table.search-table tbody tr').each((_, el) => {
    const row = $(el)
    const title = row.find('a.torrent-title-link').first().text().replace(/\s+/g, ' ').trim()
    const button = row.find('a.search-magnet-btn[data-id]').first()
    const id = button.attr('data-id')
    if (!title || !id) return
    const category = row.find('.related-posted').first().text().replace(/\s+/g, ' ').trim().replace(/^.* in /, '')
    if (!serves(category, title, query)) return
    const cells = row
      .find('td')
      .toArray()
      .map((td) => $(td).text().replace(/\s+/g, ' ').trim())
    const cell = (label: string): string | undefined => cells.find((text) => text.startsWith(label))?.slice(label.length).trim()
    const count = (label: string): number | null => {
      const digits = cell(label)?.replace(/\D/g, '')
      return digits ? Number(digits) : null
    }
    const reliable = !row
      .find('img')
      .toArray()
      .some((img) => UNRELIABLE_COUNTS.test($(img).attr('src') ?? ''))
    const seeders = count('Seeds')
    if (!seeders) return
    rows.push({
      id,
      hash: button.attr('data-hash') ?? '',
      name: button.attr('data-name') ?? '',
      title,
      sizeBytes: parseSize(cell('Size') ?? ''),
      seeders: reliable ? seeders : null,
      leechers: reliable ? count('Leechs') : null,
      publishedAt: isoDate(row.find('td span[title]').first().attr('title'))
    })
  })
  return rows
}

interface MagnetAnswer {
  success: boolean
  url?: string
  error?: string
  /** Seconds to leave the site alone, when it was asked for too many links. */
  wait?: number
}

export interface ExtOptions {
  siteName: string
  accept?: (title: string) => boolean
}

export type ExtSearch = (sender: Sender, query: IndexerQuery, options: ExtOptions) => Promise<RawRelease[]>

export function createExt(now: () => number): ExtSearch {
  /** Row id → magnet link: the same copies come back for every spelling and in later searches. */
  const magnets = new Map<string, string>()
  let quietUntil = 0

  return async (sender, query, { siteName, accept }) => {
    if (now() < quietUntil) return []
    const target = { name: siteName, delaySeconds: 1 }
    const url = new URL('browse/', EXT_URL)
    url.searchParams.set('q', textWithSeasonTag(query))
    const category = query.content?.includes('anime') ? undefined : CATEGORY[query.media]
    if (category !== undefined) url.searchParams.set('cat', String(category))
    url.searchParams.set('sort', 'seeds')
    url.searchParams.set('order', 'desc')
    const list = await sender.send(target, { url: url.toString() })

    const wanted = readRows(list.text, query)
      .filter((row) => accept?.(row.title) ?? true)
      .sort((a, b) => (b.seeders ?? 0) - (a.seeders ?? 0))
    if (wanted.length === 0) return []
    const token = /searchPageToken\s*=\s*['"]([0-9a-f]+)/.exec(list.text)?.[1]
    const session = /csrf-token"\s+content="([^"]+)/.exec(list.text)?.[1]
    if (!token || !session) throw new AppError('NETWORK', `${siteName}'s page no longer holds the keys to its links`)
    const cookie = cookieHeaderFrom(list.headers['set-cookie'])

    const magnetOf = async (row: Row): Promise<string> => {
      const timestamp = Math.floor(now() / 1000)
      const hmac = createHash('sha256').update(`${row.id}|${timestamp}|${token}`).digest('hex')
      const sent = await sender.send(target, {
        url: new URL('ajax/getSearchMagnet.php', EXT_URL).toString(),
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded; charset=UTF-8',
          'x-requested-with': 'XMLHttpRequest',
          referer: url.toString(),
          ...(cookie ? { cookie } : {})
        },
        body: new URLSearchParams({ torrent_id: row.id, hash: row.hash, name: row.name, timestamp: String(timestamp), hmac, sessid: session }).toString()
      })
      const answer = JSON.parse(sent.text) as MagnetAnswer
      if (answer.wait) quietUntil = now() + answer.wait * 1000
      if (!answer.success || !answer.url?.startsWith('magnet:')) throw new AppError('NETWORK', `${siteName} gave no link: ${answer.error ?? 'no reason'}`)
      return answer.url
    }

    const out: RawRelease[] = []
    let asked = 0
    for (const row of wanted) {
      let magnet = magnets.get(row.id)
      if (!magnet) {
        if (asked === LINKS_PER_SEARCH || now() < quietUntil) continue
        asked++
        try {
          magnet = await magnetOf(row)
        } catch (error) {
          // The copies whose link is already here are still worth having. A site that asked for a pause is not broken.
          if (out.length > 0 || now() < quietUntil) break
          throw error
        }
        magnets.set(row.id, magnet)
      }
      out.push({
        title: row.title,
        site: siteName,
        definitionId: EXT_ID,
        private: false,
        sizeBytes: row.sizeBytes,
        seeders: row.seeders,
        leechers: row.leechers,
        magnet,
        torrentUrl: null,
        infohash: infohashOf(null, magnet),
        publishedAt: row.publishedAt
      })
    }
    return out
  }
}
