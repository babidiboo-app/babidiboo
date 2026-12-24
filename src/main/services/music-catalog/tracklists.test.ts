import { describe, expect, it } from 'vitest'
import { LP, RG, linkinParkRoutes, musicKit } from '@test/helpers/music'

describe('artist tracklists', () => {
  it('gives every official album and EP release with its tracks, singles and broadcasts left out', async () => {
    const { catalog } = musicKit(linkinParkRoutes())
    const got = await catalog.tracklists(LP)
    expect(got.map((r) => [r.albumId, r.albumTitle, r.year, r.date, r.tracks])).toEqual([
      [RG.HT, 'Hybrid Theory', '2000', '2000-10-24', ['One Step Closer', 'Crawling', 'In the End']],
      [RG.LIVE, 'Live in Texas', '2003', '2003-11-18', ['Crawling', 'Numb']],
      [RG.ME, 'Meteora', '2003', '2003-03-25', ['Somewhere I Belong', 'Numb', 'Faint']],
      [RG.COMP, 'Greatest Hits', '2010', '2010-01-01', ['Numb', 'In the End']],
      [RG.HT, 'Hybrid Theory', '2000', '2020-10-09', ['One Step Closer', 'Crawling', 'In the End', 'Pts.OF.Athrty']],
      [RG.DEMO, 'Rare Demo', expect.any(String), '', ['Lost Track (demo)']]
    ])
  })

  it('reads the same cached pages as the artist page', async () => {
    const kit = musicKit(linkinParkRoutes())
    await kit.catalog.artist(LP)
    const asked = kit.log.filter((l) => l.url.includes('/release?')).length
    await kit.catalog.tracklists(LP)
    expect(kit.log.filter((l) => l.url.includes('/release?'))).toHaveLength(asked)
  })
})
