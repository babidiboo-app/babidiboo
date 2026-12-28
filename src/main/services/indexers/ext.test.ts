import { createHash } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { fixture } from '@test/helpers/http'
import type { IndexerQuery } from '.'
import { createExt, LINKS_PER_SEARCH, readRows } from './ext'
import type { Sender } from './sender'

const PAGE = fixture('indexers', 'ext-search.html')
const TOKEN = '1ec7fafc2cd06cc0faf01ed568730f6c'
const film: IndexerQuery = { media: 'movie', text: 'dune 2021' }
const btih = (id: string): string => id.padStart(40, '0')
const magnet = (id: string): string => `magnet:?xt=urn:btih:${btih(id)}`

/** ExT as `answer` makes it reply to each link request (default: the link), with a clock. */
function site(answer: (id: string) => object = (id) => ({ success: true, url: magnet(id) }), page = PAGE) {
  const clock = { now: Date.parse('2026-12-28T12:00:00Z') }
  const lists: URL[] = []
  const links: { id: string; form: URLSearchParams; headers: Record<string, string> }[] = []
  const sender = {
    send: async (_: unknown, request: { url: string; headers?: Record<string, string>; body?: string }) => {
      if (!request.url.endsWith('getSearchMagnet.php')) {
        lists.push(new URL(request.url))
        return { text: page, headers: { 'set-cookie': 'PHPSESSID=abc123; path=/; HttpOnly' } }
      }
      const form = new URLSearchParams(request.body)
      const id = form.get('torrent_id')!
      links.push({ id, form, headers: request.headers ?? {} })
      return { text: JSON.stringify(answer(id)), headers: {} }
    }
  } as unknown as Sender
  const ext = createExt(() => clock.now)
  return { lists, links, clock, search: (query = film, accept?: (title: string) => boolean) => ext(sender, query, { siteName: 'ExT', ...(accept ? { accept } : {}) }) }
}

describe('readRows', () => {
  it('reads a row: title, size, counts and day', () => {
    expect(readRows(PAGE, film).find((r) => r.id === '8567982')).toMatchObject({
      title: 'Dune (2021) 1080p WEBRip YTS YIFY',
      sizeBytes: 2.75 * 1024 ** 3,
      seeders: 3297,
      leechers: 1331,
      publishedAt: '2021-10-17T00:00:00.000Z'
    })
  })

  it.each([
    ['movie', ['101', '8567982', '103']],
    ['tv', ['105']],
    ['book', ['106']],
    ['audiobook', ['107']]
  ] as const)('keeps only the copies somebody shares of a %s', (media, ids) => {
    expect(readRows(PAGE, { media, text: 'dune' }).map((r) => r.id)).toEqual(ids)
  })
})

describe('ExT search', () => {
  it('signs each link request with the key of the page and sends its session back', async () => {
    const { lists, links, clock, search } = site()
    const found = await search()
    expect(lists[0]!.searchParams.get('q')).toBe('dune 2021')
    expect(lists[0]!.searchParams.get('cat')).toBe('1')
    const seconds = clock.now / 1000
    const { form, headers } = links[0]!
    expect(form.get('hmac')).toBe(createHash('sha256').update(`8567982|${seconds}|${TOKEN}`).digest('hex'))
    expect(form.get('timestamp')).toBe(String(seconds))
    expect(form.get('sessid')).toBe('33dbb041cbe6de5595a2d0026ffcd1ac')
    expect(headers.cookie).toBe('PHPSESSID=abc123')
    expect(found[0]).toMatchObject({ definitionId: 'ext', site: 'ExT', magnet: magnet('8567982'), infohash: btih('8567982') })
  })

  it('lists copies from trackers with false counts last, without a count', async () => {
    const found = await site().search()
    expect(found.map((r) => [r.infohash, r.seeders])).toEqual([
      [btih('8567982'), 3297],
      [btih('103'), 40],
      [btih('101'), null]
    ])
  })

  it('asks a link once per copy, and none for a copy nobody wants', async () => {
    const { links, search } = site()
    await search(film, (title) => title.includes('1080p'))
    expect(links.map((l) => l.id)).toEqual(['8567982'])
    await search()
    expect(links.map((l) => l.id)).toEqual(['8567982', '103', '101'])
  })

  it('asks only so many links per search', async () => {
    const [head, rest] = PAGE.split('<tbody>') as [string, string]
    const body = Array.from({ length: LINKS_PER_SEARCH + 3 }, (_, i) => rest.split('</tr>')[1]!.replaceAll('8567982', String(500 + i)) + '</tr>').join('')
    const { links, search } = site(undefined, `${head}<tbody>${body}${rest.slice(rest.indexOf('</tbody>'))}`)
    expect(await search()).toHaveLength(LINKS_PER_SEARCH)
    expect(links).toHaveLength(LINKS_PER_SEARCH)
  })

  it('told to wait: keeps the links it has, then leaves the site alone for that long', async () => {
    let busy = true
    const { lists, clock, search } = site((id) => (busy && id !== '8567982' ? { success: false, error: 'Too many requests. Please wait a moment.', wait: 60 } : { success: true, url: magnet(id) }))
    expect(await search()).toHaveLength(1)
    busy = false
    clock.now += 59_000
    expect(await search()).toEqual([])
    expect(lists).toHaveLength(1)
    clock.now += 1_000
    expect(await search()).toHaveLength(3)
  })

  it('told to wait before any link: finds nothing, and that is no failure', async () => {
    expect(await site(() => ({ success: false, error: 'Too many requests.', wait: 60 })).search()).toEqual([])
  })

  it('fails when the site refuses every link or its page lost its keys, so the site counts as broken', async () => {
    await expect(site(() => ({ success: false, error: 'Invalid session' })).search()).rejects.toThrow('Invalid session')
    await expect(site(undefined, PAGE.replace('searchPageToken', 'other')).search()).rejects.toMatchObject({ code: 'NETWORK' })
  })
})
