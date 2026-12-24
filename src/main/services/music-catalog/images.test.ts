import { describe, expect, it, vi } from 'vitest'
import { LP, RG, musicKit, type Route } from '@test/helpers/music'

const PNG = new Uint8Array([137, 80, 78, 71])
const artistRels = (relations: unknown[]) => ({ match: `/artist/${LP}?fmt=json&inc=url-rels`, body: { id: LP, name: 'Linkin Park', relations } })

describe('album covers', () => {
  it('serves the small front cover from the Cover Art Archive', async () => {
    const { catalog, log } = musicKit([{ match: `/release-group/${RG.ME}/front-250`, headers: { 'content-type': 'image/jpeg' }, body: PNG }])
    const res = await catalog.image(`cover/${RG.ME}`)
    expect(res!.status).toBe(200)
    expect(res!.headers.get('content-type')).toBe('image/jpeg')
    expect(new Uint8Array(await res!.arrayBuffer())).toEqual(PNG)
    expect(log).toHaveLength(1)
  })

  it('has no picture when the archive has none', async () => {
    const { catalog } = musicKit([{ match: '/front-250', status: 404, body: '' }])
    expect(await catalog.image(`cover/${RG.ME}`)).toBeNull()
  })

  it('asks the archive once a day', async () => {
    const { catalog, log, clock } = musicKit([{ match: '/front-250', body: PNG }])
    await catalog.image(`cover/${RG.ME}`)
    await catalog.image(`cover/${RG.ME}`)
    expect(log).toHaveLength(1)
    clock.advance(25 * 3_600_000)
    await catalog.image(`cover/${RG.ME}`)
    expect(log).toHaveLength(2)
  })

  it.each(['cover/not-an-id', 'cover', `cover/${RG.ME}/extra`, `other/${RG.ME}`, ''])('refuses %j without any request', async (path) => {
    const { catalog, log } = musicKit([])
    expect(await catalog.image(path)).toBeNull()
    expect(log).toHaveLength(0)
  })
})

describe('pictures of a page the user left', () => {
  it('are dropped, waiting or under way, when another page opens', async () => {
    const { catalog, log } = musicKit([
      { match: `/release-group/${RG.ME}/front-250`, body: PNG, hold: () => new Promise<void>(() => undefined) },
      { match: `/release-group/${RG.HT}/front-250`, body: PNG }
    ])
    catalog.openPage()
    const underWay = catalog.image(`cover/${RG.ME}`)
    const waiting = catalog.image(`cover/${RG.HT}`)
    await vi.waitFor(() => expect(log).toHaveLength(1))
    catalog.openPage()
    await expect(underWay).rejects.toMatchObject({ code: 'CANCELLED' })
    await expect(waiting).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(log.map((l) => l.url)).toEqual([expect.stringContaining(RG.ME)])
    // The page now on screen still gets its own.
    expect((await catalog.image(`cover/${RG.HT}`))!.status).toBe(200)
  })

  it('an artist photo dropped this way is not "no photo", and asks no further source', async () => {
    const { catalog, log } = musicKit([{ match: 'theaudiodb.com', body: { artists: null }, hold: () => new Promise<void>(() => undefined) }])
    catalog.openPage()
    const photo = catalog.image(`artist/${LP}`)
    await vi.waitFor(() => expect(log).toHaveLength(1))
    catalog.openPage()
    await expect(photo).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(log.map((l) => l.host)).toEqual(['www.theaudiodb.com'])
  })
})

describe('artist photos', () => {
  const audiodb = (thumb: string | null): Route => ({ match: 'theaudiodb.com', body: { artists: thumb ? [{ strArtistThumb: thumb }] : null } })
  const photo: Route = { match: (r) => r.url.includes('/img/') || r.url.includes('Special:FilePath') || r.url.includes('fanart-pic'), body: PNG }

  it('takes the AudioDB thumbnail first', async () => {
    const { catalog, log } = musicKit([audiodb('https://img.example/img/lp.jpg'), photo])
    expect(new Uint8Array(await (await catalog.image(`artist/${LP}`))!.arrayBuffer())).toEqual(PNG)
    expect(log.at(-1)!.url).toBe('https://img.example/img/lp.jpg/small')
    expect(log).toHaveLength(2)
  })

  it('skips Fanart.tv without a key', async () => {
    const { catalog, log } = musicKit([audiodb(null), artistRels([])])
    expect(await catalog.image(`artist/${LP}`)).toBeNull()
    expect(log.some((l) => l.url.includes('fanart.tv'))).toBe(false)
  })

  it('uses Fanart.tv with the key, and keeps the key out of the cache', async () => {
    const routes: Route[] = [audiodb(null), { match: 'fanart.tv', body: { artistthumb: [{ url: 'https://fanart-pic.example/lp.jpg' }] } }, photo]
    const kit = musicKit(routes, { fanartKey: 'SECRET-KEY' })
    expect(await kit.catalog.image(`artist/${LP}`)).not.toBeNull()
    expect(kit.log.find((l) => l.url.includes('fanart.tv'))!.url).toContain('api_key=SECRET-KEY')
    const keys = kit.cacheDb.prepare('SELECT * FROM http_cache').all().map((r) => JSON.stringify(r))
    expect(keys.some((k) => k.includes('SECRET-KEY'))).toBe(false)
  })

  it('falls back to the Commons photo MusicBrainz links', async () => {
    const { catalog, log } = musicKit([
      audiodb(null),
      artistRels([{ type: 'image', url: { resource: 'https://commons.wikimedia.org/wiki/File:Linkin%20Park%202014.jpg' } }]),
      photo
    ])
    expect(await catalog.image(`artist/${LP}`)).not.toBeNull()
    expect(log.at(-1)!.url).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Linkin_Park_2014.jpg?width=250')
  })

  it('then asks Wikidata for the photo', async () => {
    const { catalog, log } = musicKit([
      audiodb(null),
      artistRels([{ type: 'wikidata', url: { resource: 'https://www.wikidata.org/wiki/Q12345' } }]),
      { match: 'wikidata.org/w/api.php', body: { claims: { P18: [{ mainsnak: { datavalue: { value: 'Chester Bennington.jpg' } } }] } } },
      photo
    ])
    expect(await catalog.image(`artist/${LP}`)).not.toBeNull()
    expect(log.at(-1)!.url).toBe('https://commons.wikimedia.org/wiki/Special:FilePath/Chester_Bennington.jpg?width=250')
  })

  it('a failing source does not stop the next one', async () => {
    const { catalog } = musicKit([
      { match: 'theaudiodb.com', status: 500, body: '' },
      artistRels([{ type: 'image', url: { resource: 'https://commons.wikimedia.org/wiki/File:A.jpg' } }]),
      photo
    ])
    expect(await catalog.image(`artist/${LP}`)).not.toBeNull()
  })

  it('has no picture when nobody knows the artist', async () => {
    const { catalog } = musicKit([audiodb(null), artistRels([])])
    expect(await catalog.image(`artist/${LP}`)).toBeNull()
  })

  it('has no picture when the found address does not answer with an image', async () => {
    const { catalog } = musicKit([audiodb('https://img.example/img/gone.jpg'), { match: '/img/', status: 404, body: '' }])
    expect(await catalog.image(`artist/${LP}`)).toBeNull()
  })
})
