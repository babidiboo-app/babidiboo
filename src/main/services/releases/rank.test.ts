import { describe, expect, it } from 'vitest'
import { defaultSettings } from '@shared/types'
import type { AudioPreference, GrabTarget, Settings } from '@shared/types'
import type { RawRelease } from '../indexers'
import { rank } from './index'
import type { RankInput } from './index'

const GB = 1_000_000_000
const MB = 1_000_000

function rel(title: string, sizeBytes: number | null, seeders: number | null, site = 'SiteA'): RawRelease {
  return {
    title,
    site,
    definitionId: site.toLowerCase(),
    private: false,
    sizeBytes,
    seeders,
    leechers: 0,
    magnet: `magnet:?xt=urn:btih:${title.length}`,
    torrentUrl: null,
    infohash: null,
    publishedAt: null
  }
}

function settings(patch: { video?: Partial<Settings['quality']['video']>; music?: Partial<Settings['quality']['music']> } = {}): Settings {
  const s = defaultSettings({ movies: '/m', tv: '/t', music: '/u', books: '/b' })
  s.quality.video = { ...s.quality.video, ...patch.video }
  s.quality.music = { ...s.quality.music, ...patch.music }
  return s
}

const customVideo = (v: Partial<Settings['quality']['video']>) => settings({ video: { mode: 'custom', ...v } })

const movie: GrabTarget = { kind: 'movie', tmdbId: 1 }

function run(releases: RawRelease[], extra: Partial<RankInput> = {}) {
  return rank({
    target: movie,
    releases,
    settings: settings(),
    runtimeMinutes: 120,
    downloadedNames: new Set(),
    ...extra
  })
}

const titles = (r: ReturnType<typeof rank>) => r.rows.map((x) => x.release.title)

// A 2 h film at 1080p: 10–80 MB/min → 1.2 GB … 9.6 GB; above 60 MB/min (7.2 GB) only when nothing smaller passes.
const M1080 = (tag: string) => `Film.2020.1080p.WEB-DL.${tag}`

describe('size per minute (hard limits)', () => {
  const cases: Array<[string, number, string, boolean]> = [
    ['1080p minimum, exact', 1.2 * GB, '1080p', true],
    ['1080p just under the minimum', 1.2 * GB - 1, '1080p', false],
    ['1080p maximum, exact', 9600 * MB, '1080p', true],
    ['1080p just over the maximum', 9600 * MB + 1, '1080p', false],
    ['720p minimum (5 MB/min)', 600 * MB, '720p', true],
    ['720p under', 600 * MB - 1, '720p', false],
    ['720p maximum (25 MB/min)', 3 * GB, '720p', true],
    ['720p over', 3 * GB + 1, '720p', false],
    ['480p minimum (2 MB/min)', 240 * MB, '480p', true],
    ['480p maximum (12 MB/min)', 1.44 * GB, '480p', true],
    ['480p over', 1.44 * GB + 1, '480p', false],
    ['4K minimum (30 MB/min)', 3.6 * GB, '2160p', true],
    ['4K under', 3.6 * GB - 1, '2160p', false],
    ['4K maximum (180 MB/min)', 21.6 * GB, '2160p', true],
    ['4K over', 21.6 * GB + 1, '2160p', false]
  ]
  it.each(cases)('%s', (_label, size, resolution, picked) => {
    const s = settings({ video: { resolution: { movies: resolution as '480p', tv: '1080p' } } })
    const name = `Film.2020.${resolution}.WEB-DL.x264-G`
    const r = run([rel(name, size, 50)], { settings: s })
    expect(r.best?.release.title ?? null).toBe(picked ? name : null)
    expect(r.rows).toHaveLength(1)
  })

  it('scales with the runtime (Dune Part Two at 2 h 46 caps near 13.3 GB)', () => {
    const big = rel('Dune.2024.1080p.WEB-DL.x264-G', 13 * GB, 50)
    expect(run([big], { runtimeMinutes: 166 }).best).not.toBeNull()
    expect(run([big], { runtimeMinutes: 120 }).best).toBeNull()
  })

  it('applies no size filter when the runtime is unknown', () => {
    const huge = rel(M1080('x264-G'), 80 * GB, 50)
    expect(run([huge], { runtimeMinutes: null }).best).not.toBeNull()
    expect(run([rel(M1080('x264-G'), null, 50)], { runtimeMinutes: null }).best).not.toBeNull()
  })

  it('never picks a release whose size is unknown when a runtime is known', () => {
    expect(run([rel(M1080('x264-G'), null, 50)]).best).toBeNull()
  })

  it('size limits hold whatever the codec', () => {
    const r = run([rel('Film.2020.1080p.WEB-DL.x265-G', 10 * GB, 500)])
    expect(r.best).toBeNull()
  })
})

describe('seeders: at least 5, then bands', () => {
  it('drops 4 seeders, keeps 5', () => {
    expect(run([rel(M1080('x264-A'), 3 * GB, 4)]).best).toBeNull()
    expect(run([rel(M1080('x264-A'), 3 * GB, 5)]).best).not.toBeNull()
  })

  it('treats unknown seeders as too few to trust', () => {
    expect(run([rel(M1080('x264-A'), 3 * GB, null)]).best).toBeNull()
  })

  it.each([
    [4, 'risky', 0],
    [5, 'few', 1],
    [19, 'few', 1],
    [20, 'popular', 2],
    [99, 'popular', 2],
    [100, 'veryPopular', 3]
  ])('%i seeders is %s', (seeders, trust, pips) => {
    const row = run([rel(M1080('x264-A'), 3 * GB, seeders)]).rows[0]?.row
    expect(row?.trust).toBe(trust)
    expect(row?.trustPips).toBe(pips)
  })

  it('many sharers beat a somewhat smaller copy that few people share', () => {
    const r = run([rel(M1080('x264-SMALL'), 2 * GB, 6), rel(M1080('x264-BIG'), 3 * GB, 150)])
    expect(r.best?.release.title).toBe(M1080('x264-BIG'))
  })

  it('a copy that may never finish does not win on size alone, even when far smaller', () => {
    const r = run([rel(M1080('x264-TINY'), 1.5 * GB, 5), rel(M1080('x264-BIG'), 4 * GB, 150)])
    expect(r.best?.release.title).toBe(M1080('x264-BIG'))
  })

  it('sharers have diminishing returns: 150 and 2000 count the same', () => {
    const r = run([rel(M1080('x264-A'), 3 * GB, 2000), rel(M1080('x264-B'), 2 * GB, 150)])
    expect(r.best?.release.title).toBe(M1080('x264-B'))
  })

  it('a smaller file wins between copies that are about as well shared', () => {
    const r = run([rel(M1080('x264-BIG'), 6 * GB, 90), rel(M1080('x264-SMALL'), 2 * GB, 60)])
    expect(r.best?.release.title).toBe(M1080('x264-SMALL'))
  })

  it('equal size and sharers: input order', () => {
    const r = run([rel(M1080('x264-A'), 2 * GB, 60), rel(M1080('x264-B'), 2 * GB, 60), rel(M1080('x264-C'), 2 * GB, 20)])
    expect(titles(r)).toEqual([M1080('x264-A'), M1080('x264-B'), M1080('x264-C')])
  })
})

describe('film year: a weight, not a filter', () => {
  const copy = (name: string, seeders = 300) => rel(`${name}.1080p.WEB-DL.x264-GRP`, 3 * GB, seeders)

  it('orders the five tiers: release year, another year it came out, one off, no year, further away', () => {
    const r = run([copy('Film.2010'), copy('Film'), copy('Film.2023'), copy('Film.2022'), copy('Film.2020')], { years: { main: 2020, known: [2022] } })
    expect(titles(r).map((t) => t.split('.1080p')[0])).toEqual(['Film.2020', 'Film.2022', 'Film.2023', 'Film', 'Film.2010'])
    expect(r.rows.every((x) => x.ok)).toBe(true)
  })

  it('a copy with no year loses to one with the release year, all else equal', () => {
    expect(run([copy('Film'), copy('Film.2020')], { years: { main: 2020, known: [] } }).best?.release.title).toContain('2020')
  })

  it('Plan 9 from Outer Space (TMDB 1957, opened 1959): the 1959 copy is chosen over one further away', () => {
    const r = run(
      [rel('Plan.9.from.Outer.Space.1962.1080p.BluRay.x264', 2 * GB, 45), rel('Plan.9.from.Outer.Space.1959.1080p.BluRay.x264', 2 * GB, 45)],
      { runtimeMinutes: 79, years: { main: 1957, known: [1959] } }
    )
    expect(r.best?.release.title).toBe('Plan.9.from.Outer.Space.1959.1080p.BluRay.x264')
  })

  it('a far year outweighs plenty of sharers, yet is still taken when it is all there is', () => {
    const years = { main: 2020, known: [] }
    expect(run([copy('Film.2010', 900), copy('Film.2020', 8)], { years }).best?.release.title).toContain('2020')
    expect(run([copy('Film.2010', 900)], { years }).best?.release.title).toContain('2010')
  })

  it('no years given (TV, music): the year is not weighed', () => {
    const r = run([copy('Film.2010'), copy('Film.2020')])
    expect(r.rows[0]!.score).toBe(r.rows[1]!.score)
  })
})

describe('codec preference', () => {
  // Grave of the Fireflies: the YTS HEVC copy, very popular and 1.5 GB, against a 4 GB H.264 copy few people share.
  const FIREFLIES = ['Grave.of.the.Fireflies.1988.1080p.BluRay.x265-YTS', 'Grave.of.the.Fireflies.1988.1080p.BluRay.x264-GRP']

  it('Default: a much smaller HEVC copy that is well shared beats a big H.264 copy few share', () => {
    const r = run([rel(FIREFLIES[1]!, 4 * GB, 12), rel(FIREFLIES[0]!, 1.5 * GB, 900)])
    expect(r.best?.release.title).toBe(FIREFLIES[0])
  })

  it('Default: a little smaller HEVC copy does not beat the preferred H.264 copy', () => {
    const r = run([rel(FIREFLIES[0]!, 1.5 * GB, 900), rel(FIREFLIES[1]!, 2 * GB, 900)])
    expect(r.best?.release.title).toBe(FIREFLIES[1])
  })

  it('Default: more than twice smaller wins when both are as well shared; under twice smaller does not', () => {
    const h264 = rel('Film.2020.1080p.WEB-DL.x264-A', 4 * GB, 300)
    expect(run([h264, rel('Film.2020.1080p.WEB-DL.x265-B', 1.8 * GB, 300)]).best?.release.title).toContain('x265')
    expect(run([h264, rel('Film.2020.1080p.WEB-DL.x265-B', 2.1 * GB, 300)]).best?.release.title).toContain('x264')
  })

  it('Default: a small HEVC copy few people share loses to a well shared H.264 copy', () => {
    const r = run([rel(FIREFLIES[0]!, 1.5 * GB, 7), rel(FIREFLIES[1]!, 4 * GB, 300)])
    expect(r.best?.release.title).toBe(FIREFLIES[1])
  })

  it('Prefer storage efficiency: the same copies, HEVC wins both the big and the small gap', () => {
    const s = customVideo({ codecProfile: 'preferStorage' })
    expect(run([rel(FIREFLIES[1]!, 4 * GB, 12), rel(FIREFLIES[0]!, 1.5 * GB, 900)], { settings: s }).best?.release.title).toBe(FIREFLIES[0])
    expect(run([rel(FIREFLIES[0]!, 1.5 * GB, 900), rel(FIREFLIES[1]!, 2 * GB, 900)], { settings: s }).best?.release.title).toBe(FIREFLIES[0])
  })

  it('Prefer storage efficiency: an H.264 copy far smaller than the HEVC one still wins', () => {
    const s = customVideo({ codecProfile: 'preferStorage' })
    const r = run([rel('Film.2020.1080p.WEB-DL.x264-A', 1.3 * GB, 300), rel('Film.2020.1080p.WEB-DL.x265-B', 6 * GB, 300)], { settings: s })
    expect(r.best?.release.title).toContain('x264')
  })

  it('takes HEVC only when no H.264 copy is left', () => {
    const r = run([
      rel('Film.2020.1080p.WEB-DL.x265-HEVC', 3 * GB, 50),
      rel('Film.2020.1080p.WEB-DL.x264-AVC', 10 * GB, 500), // over the limit
      rel('Film.2020.1080p.WEB-DL.x264-FEW', 3 * GB, 2) // too few seeders
    ])
    expect(r.best?.release.title).toBe('Film.2020.1080p.WEB-DL.x265-HEVC')
  })

  it('H.264 spelled h264, H.264 or AVC counts', () => {
    for (const codec of ['h264', 'H.264', 'AVC']) {
      const r = run([rel('Film.2020.1080p.WEB-DL.x265-A', 2.5 * GB, 100), rel(`Film.2020.1080p.WEB-DL.${codec}-B`, 3 * GB, 100)])
      expect(r.best?.release.title).toContain(codec)
    }
  })

  it('a name with no codec ranks between H.264 and HEVC, all else equal', () => {
    const r = run([
      rel('Film.2020.1080p.WEB-DL.x265-A', 2 * GB, 100),
      rel('Film.2020.1080p.WEB-DL-B', 2 * GB, 100),
      rel('Film.2020.1080p.WEB-DL.x264-C', 2 * GB, 100)
    ])
    expect(titles(r)).toEqual(['Film.2020.1080p.WEB-DL.x264-C', 'Film.2020.1080p.WEB-DL-B', 'Film.2020.1080p.WEB-DL.x265-A'])
  })

  it('Prefer storage efficiency flips it: HEVC first, H.264 only when no HEVC is left', () => {
    const s = customVideo({ codecProfile: 'preferStorage' })
    const both = run([rel('Film.2020.1080p.WEB-DL.x264-A', 2 * GB, 500), rel('Film.2020.1080p.WEB-DL.x265-B', 2.5 * GB, 400)], { settings: s })
    expect(both.best?.release.title).toBe('Film.2020.1080p.WEB-DL.x265-B')
    const only = run([rel('Film.2020.1080p.WEB-DL.x264-A', 2 * GB, 500)], { settings: s })
    expect(only.best?.release.title).toBe('Film.2020.1080p.WEB-DL.x264-A')
  })

  it('ignores the Customize profile while the mode is Use defaults', () => {
    for (const codecProfile of ['compatibility', 'storage', 'preferStorage'] as const) {
      const s = settings({ video: { mode: 'default', codecProfile } })
      const r = run([rel('Film.2020.1080p.WEB-DL.x264-A', 2 * GB, 50), rel('Film.2020.1080p.WEB-DL.x265-B', 2 * GB, 50)], { settings: s })
      expect(r.best?.release.title).toBe('Film.2020.1080p.WEB-DL.x264-A')
    }
  })
})

describe('video format profiles', () => {
  const h264 = rel('Film.2020.1080p.WEB-DL.x264-A', 2 * GB, 500)
  const hevc = rel('Film.2020.1080p.WEB-DL.x265-B', 4 * GB, 5)
  const hevcNear = rel('Film.2020.1080p.WEB-DL.x265-N', 2.4 * GB, 450)
  const untagged = rel('Film.2020.1080p.WEB-DL-C', 3 * GB, 200)
  const pick = (codecProfile: Settings['quality']['video']['codecProfile'], pool: RawRelease[]) =>
    run(pool, { settings: customVideo({ codecProfile }) })

  it('Default: both allowed, H.264 first', () => {
    expect(pick('default', [hevc, h264]).best?.release.title).toBe(h264.title)
    expect(pick('default', [hevc]).best?.release.title).toBe(hevc.title)
  })

  it('Prefer storage efficiency: both allowed, HEVC first, even against a slightly better-shared H.264 copy', () => {
    expect(pick('preferStorage', [h264, hevcNear]).best?.release.title).toBe(hevcNear.title)
    expect(pick('preferStorage', [h264]).best?.release.title).toBe(h264.title)
  })

  it('Compatibility only: HEVC is never picked by Auto, even when it is all there is', () => {
    expect(pick('compatibility', [hevc, h264]).best?.release.title).toBe(h264.title)
    expect(pick('compatibility', [hevc]).best).toBeNull()
    expect(pick('compatibility', [hevc, untagged]).best?.release.title).toBe(untagged.title)
  })

  it('Storage efficiency only: H.264 and copies not known to be HEVC are never picked, even when HEVC is poorly seeded', () => {
    expect(pick('storage', [h264, untagged, hevc]).best?.release.title).toBe(hevc.title)
    expect(pick('storage', [h264, untagged]).best).toBeNull()
  })

  it('a name that says AV1 states its format: never guessed, below a named HEVC copy, kept out by both "only" profiles', () => {
    // Un village français (audit 2026-12-12): the AV1 season pack went as "(HEVC?)" and beat the named x265 one.
    const av1 = rel('Film.2020.1080p.WEBRip.EAC3.2.0.AV1-SEW', 2 * GB, 100)
    const x265 = rel('Film.2020.1080p.WEBrip.EAC3.2.0.x265-KFL', 2 * GB, 100)
    const r = pick('default', [av1, x265])
    expect(r.best?.release.title).toBe(x265.title)
    const row = r.rows.find((c) => c.release === av1)!.row
    expect(row.codec).toBe('av1')
    expect(row.guessedCodec).toBeNull()
    expect(pick('default', [av1]).best?.release.title).toBe(av1.title)
    expect(pick('compatibility', [av1]).best).toBeNull()
    expect(pick('storage', [av1]).best).toBeNull()
  })

  it('an excluded copy is still listed for Interactive, after the ones Auto may take', () => {
    expect(titles(pick('compatibility', [hevc, h264]))).toEqual([h264.title, hevc.title])
    expect(titles(pick('storage', [h264, hevc]))).toEqual([hevc.title, h264.title])
  })

  it('an exclusion beats every other preference: a well-seeded H.264 copy loses to HEVC under Storage efficiency only', () => {
    const loud = rel('Film.2020.1080p.WEB-DL.x264-LOUD', 1.5 * GB, 5000)
    expect(pick('storage', [loud, hevc]).best?.release.title).toBe(hevc.title)
  })
})

describe('resolution choice', () => {
  const pool = [
    rel('Film.2020.2160p.WEB-DL.x265-A', 10 * GB, 50),
    rel('Film.2020.1080p.WEB-DL.x264-B', 3 * GB, 50),
    rel('Film.2020.720p.WEB-DL.x264-C', 1.5 * GB, 50),
    rel('Film.2020.480p.WEB-DL.x264-D', 0.5 * GB, 50)
  ]

  it.each([
    ['480p', 'D'],
    ['720p', 'C'],
    ['1080p', 'B'],
    ['2160p', 'A']
  ] as const)('picks only %s when that is chosen', (resolution, tag) => {
    const s = settings({ video: { resolution: { movies: resolution, tv: '480p' } } })
    expect(run(pool, { settings: s }).best?.release.title).toMatch(new RegExp(`-${tag}$`))
  })

  it('Movies use the Movies choice, shows the TV choice', () => {
    const s = settings({ video: { resolution: { movies: '720p', tv: '1080p' } } })
    expect(run(pool, { settings: s }).best?.release.title).toMatch(/-C$/)
    const tvPool = [rel('Show.S01E01.720p.WEB-DL.x264-A', 500 * MB, 50), rel('Show.S01E01.1080p.WEB-DL.x264-B', 1.5 * GB, 50)]
    const r = run(tvPool, { settings: s, target: { kind: 'episode', tmdbId: 2, season: 1, episode: 1 }, runtimeMinutes: 45 })
    expect(r.best?.release.title).toMatch(/-B$/)
  })

  it('never falls back to another resolution: No good match, rows still listed', () => {
    const only720 = [rel('Film.2020.720p.WEB-DL.x264-C', 1.5 * GB, 50)]
    const r = run(only720)
    expect(r.best).toBeNull()
    expect(r.rows).toHaveLength(1)
    expect(r.rows[0]?.row.best).toBe(false)
  })

  it('a name with no resolution is never auto-picked; DVD rips count as 480p', () => {
    expect(run([rel('Film.2020.WEB-DL.x264-A', 3 * GB, 50)]).best).toBeNull()
    const s = settings({ video: { resolution: { movies: '480p', tv: '1080p' } } })
    expect(run([rel('Film.2020.DVDRip.XviD-A', 900 * MB, 50)], { settings: s }).best).not.toBeNull()
  })

  it('4K prefers HDR / Dolby Vision when one fits', () => {
    const s = settings({ video: { resolution: { movies: '2160p', tv: '1080p' } } })
    const r = run(
      [
        rel('Film.2020.2160p.WEB-DL.x265-SDR', 8 * GB, 300),
        rel('Film.2020.2160p.WEB-DL.DV.x265-DV', 12 * GB, 20),
        rel('Film.2020.2160p.WEB-DL.HDR.x265-HDR', 15 * GB, 20)
      ],
      { settings: s }
    )
    expect(r.best?.release.title).toBe('Film.2020.2160p.WEB-DL.DV.x265-DV')
    // …but only when one fits the limits.
    const none = run([rel('Film.2020.2160p.WEB-DL.x265-SDR', 8 * GB, 300), rel('Film.2020.2160p.WEB-DL.HDR.x265-HDR', 40 * GB, 300)], { settings: s })
    expect(none.best?.release.title).toBe('Film.2020.2160p.WEB-DL.x265-SDR')
  })

  it('HDR does not matter below 4K', () => {
    const r = run([rel('Film.2020.1080p.WEB-DL.HDR.x264-A', 5 * GB, 50), rel('Film.2020.1080p.WEB-DL.x264-B', 2 * GB, 50)])
    expect(r.best?.release.title).toBe('Film.2020.1080p.WEB-DL.x264-B')
  })
})

describe('whole discs (ISO, BDMV)', () => {
  const disc = rel('Film.2020.1080p.BluRay.ISO.AVC-D', 4 * GB, 500)

  it('are listed but never taken, whatever their size and even with Allow lossless', () => {
    const s = settings()
    s.quality.video.mode = 'custom'
    s.quality.video.allowLossless = true
    for (const out of [run([disc]), run([disc], { settings: s })]) {
      expect(out.best).toBeNull()
      expect(titles(out)).toEqual([disc.title])
    }
  })
})

describe('lossless video (remux)', () => {
  const remux = rel('Film.2020.1080p.BluRay.REMUX.AVC-R', 30 * GB, 200)
  const web = rel('Film.2020.1080p.WEB-DL.x264-W', 4 * GB, 50)

  it('is never picked by default, even alone and well seeded', () => {
    expect(run([remux]).best).toBeNull()
    expect(run([remux, web]).best?.release.title).toBe(web.title)
  })

  it('is still listed', () => {
    expect(titles(run([remux, web]))).toContain(remux.title)
  })

  it('stays out when the box is ticked but the mode is Use defaults', () => {
    const s = settings({ video: { mode: 'default', allowLossless: true } })
    expect(run([remux, web], { settings: s }).best?.release.title).toBe(web.title)
  })

  it('opt-in (Customize + Allow lossless) takes it, past the size ceiling, over a regular copy', () => {
    const s = customVideo({ allowLossless: true })
    expect(run([web, remux], { settings: s }).best?.release.title).toBe(remux.title)
  })

  it('opt-in keeps the floor and the seeder rule for remuxes', () => {
    const s = customVideo({ allowLossless: true })
    expect(run([rel('Film.2020.1080p.BluRay.REMUX.AVC-R', 100 * MB, 200), web], { settings: s }).best?.release.title).toBe(web.title)
    expect(run([rel('Film.2020.1080p.BluRay.REMUX.AVC-R', 30 * GB, 3), web], { settings: s }).best?.release.title).toBe(web.title)
  })
})

describe('risky and fake-looking copies', () => {
  it('lists a low-seed release flagged Risky but never picks it', () => {
    const r = run([rel(M1080('x264-LOW'), 3 * GB, 2)])
    expect(r.best).toBeNull()
    expect(r.rows[0]?.row.trust).toBe('risky')
  })

  it('risky rows sort after every pickable one, even better-looking ones', () => {
    const r = run([rel('Film.2020.1080p.WEB-DL.x264-RISKY', 1.3 * GB, 3), rel('Film.2020.1080p.WEB-DL.x265-OK', 6 * GB, 5)])
    expect(titles(r)).toEqual(['Film.2020.1080p.WEB-DL.x265-OK', 'Film.2020.1080p.WEB-DL.x264-RISKY'])
  })

  it('never picks a camera or telesync recording', () => {
    expect(run([rel('Film.2020.1080p.HDCAM.x264-A', 3 * GB, 500)]).best).toBeNull()
    expect(run([rel('Film.2020.1080p.TS.x264-A', 3 * GB, 500)]).best).toBeNull()
  })

  it('No good match when nothing is left', () => {
    const r = run([rel(M1080('x264-A'), 20 * GB, 500), rel(M1080('x264-B'), 3 * GB, 1)])
    expect(r.best).toBeNull()
    expect(r.rows.some((x) => x.row.best)).toBe(false)
  })

  it('an empty list is No good match', () => {
    expect(run([])).toEqual({ rows: [], best: null, safe: null, wrongLanguages: [], nearMiss: null })
  })
})

describe('rows', () => {
  it('only the best row carries Best match, and it is first', () => {
    const r = run([rel(M1080('x264-B'), 5 * GB, 30), rel(M1080('x264-A'), 2 * GB, 30), rel(M1080('x264-C'), 3 * GB, 3)])
    expect(r.rows.map((x) => x.row.best)).toEqual([true, false, false])
    expect(r.best).toBe(r.rows[0])
    expect(r.rows[0]?.release.title).toBe(M1080('x264-A'))
  })

  it('marks releases downloaded before, by raw name, without changing the order', () => {
    const a = rel(M1080('x264-A'), 2 * GB, 30)
    const b = rel(M1080('x264-B'), 5 * GB, 30)
    const r = run([a, b], { downloadedNames: new Set([b.title]) })
    expect(r.rows.map((x) => [x.release.title, x.row.downloaded])).toEqual([
      [a.title, false],
      [b.title, true]
    ])
  })

  it('plain words: quality label, pips, smaller file, size, raw name, site', () => {
    const s = settings({ video: { resolution: { movies: '2160p', tv: '1080p' } } })
    const r = run([rel('Film.2020.2160p.WEB-DL.DV.HDR.x265-A', 9 * GB, 150, 'C411')], { settings: s })
    expect(r.rows[0]?.row).toMatchObject({
      media: 'video',
      source: 'torrent',
      qualityLabel: '4K HDR',
      qualityPips: 5,
      smallerFile: true,
      codec: 'hevc',
      becomesMp3: false,
      sizeBytes: 9 * GB,
      trust: 'veryPopular',
      rawName: 'Film.2020.2160p.WEB-DL.DV.HDR.x265-A',
      site: 'C411'
    })
    const plain = run([rel('Film.2020.720p.WEB-DL.x264-A', 1 * GB, 50), rel('Film.2020.1080p.WEB-DL.x264-A', 3 * GB, 50)])
    expect(plain.rows.map((x) => [x.row.qualityLabel, x.row.qualityPips, x.row.smallerFile])).toEqual([
      ['1080p', 3, false],
      ['720p', 2, false]
    ])
    expect(plain.rows.map((x) => x.row.codec)).toEqual(['h264', 'h264'])
    expect(r.rows[0]?.row.codec).toBe('hevc')
    const unsaid = run([rel('Film.2020.1080p.WEB-DL-A', 3 * GB, 50)])
    expect(unsaid.rows[0]?.row.codec).toBeNull()
  })

  it('carries languages: a stated one as stated; a bare MULTi or a silent copy is not stated and gets a guess', () => {
    const multi = rel('Film.2020.MULTi.1080p.WEB-DL.x264-A', 3 * GB, 50)
    const french = rel('Film.2020.FRENCH.1080p.WEB-DL.x264-B', 3 * GB, 40)
    const silent = rel(M1080('x264-C'), 3 * GB, 30)
    const r = run([multi, french, silent], { originalLanguage: 'en' })
    const of = (x: RawRelease) => r.rows.find((y) => y.release === x)!.row
    expect([of(multi), of(french), of(silent)].map((row) => row.languages)).toEqual([null, ['fr'], null])
    expect([of(multi), of(french), of(silent)].map((row) => row.languageGuess)).toEqual([
      [
        { lang: 'en', chance: 0.97, reasons: ['multi', 'original'] },
        { lang: 'fr', chance: 0.83, reasons: ['multi'] }
      ],
      null,
      [{ lang: 'en', chance: 0.93, reasons: ['original'] }]
    ])
    // Original version of an English film: the French copy lacks English.
    expect(of(french).missingMust).toEqual(['en'])
  })

  it('every row has its own id', () => {
    const r = run([rel(M1080('x264-A'), 2 * GB, 30), rel(M1080('x264-B'), 3 * GB, 30)])
    expect(new Set(r.rows.map((x) => x.row.id)).size).toBe(2)
  })
})

describe('TV targets', () => {
  const episode = (season: number, ep: number): GrabTarget => ({ kind: 'episode', tmdbId: 7, season, episode: ep })
  const season = (n: number): GrabTarget => ({ kind: 'season', tmdbId: 7, season: n })
  const ep45 = { runtimeMinutes: 45 }
  // 1080p: 10–80 MB/min → 450 MB … 3.6 GB per 45-minute episode.

  it('episode: lists that episode, a pack with its season, and nothing else', () => {
    const r = run(
      [
        rel('Show.S03E04.1080p.WEB-DL.x264-A', 1 * GB, 50),
        rel('Show.S03E05.1080p.WEB-DL.x264-B', 1 * GB, 50),
        rel('Show.S02E04.1080p.WEB-DL.x264-C', 1 * GB, 50),
        rel('Show.S03.1080p.WEB-DL.x264-PACK', 10 * GB, 50),
        rel('Show.S02.1080p.WEB-DL.x264-OTHER', 10 * GB, 50)
      ],
      { target: episode(3, 4), seasonEpisodes: { 2: 10, 3: 10 }, ...ep45 }
    )
    expect(titles(r)).toEqual(['Show.S03E04.1080p.WEB-DL.x264-A', 'Show.S03.1080p.WEB-DL.x264-PACK'])
  })

  it('episode: a double-episode file holds both episodes', () => {
    const r = run([rel('Show.S02E01E02.1080p.WEB-DL.x264-A', 2 * GB, 50)], { target: episode(2, 2), ...ep45 })
    expect(r.best).not.toBeNull()
    // …and its size is judged for two episodes: 2 GB / 2 = 1 GB each.
    const tooSmall = run([rel('Show.S02E01E02.1080p.WEB-DL.x264-A', 800 * MB, 50)], { target: episode(2, 1), ...ep45 })
    expect(tooSmall.best).toBeNull()
  })

  it('episode: the score alone decides between the episode itself and a pack that holds it', () => {
    const pack = rel('Show.S03.1080p.WEB-DL.x264-PACK', 10 * GB, 500)
    const one = rel('Show.S03E04.1080p.WEB-DL.x264-ONE', 2.5 * GB, 5)
    const opts = { target: episode(3, 4), seasonEpisodes: { 3: 10 }, ...ep45 }
    // A well-shared pack beats a barely shared copy of the episode…
    expect(run([pack, one], opts).best?.release.title).toBe(pack.title)
    // …and a well-shared copy of the episode beats a barely shared pack.
    const sharedOne = rel('Show.S03E04.1080p.WEB-DL.x264-ONE', 1 * GB, 500)
    const thinPack = rel('Show.S03.1080p.WEB-DL.x264-PACK', 10 * GB, 5)
    expect(run([thinPack, sharedOne], opts).best?.release.title).toBe(sharedOne.title)
    expect(run([pack], opts).best?.release.title).toBe(pack.title)
  })

  it('season: lists packs for the season and its single episodes, never another season', () => {
    const r = run(
      [rel('Show.S03E04.1080p.WEB-DL.x264-ONE', 1 * GB, 50), rel('Show.S03.1080p.WEB-DL.x264-PACK', 10 * GB, 50), rel('Show.S04.1080p.WEB-DL.x264-NEXT', 10 * GB, 50)],
      { target: season(3), seasonEpisodes: { 3: 10 }, ...ep45 }
    )
    expect(new Set(titles(r))).toEqual(new Set(['Show.S03E04.1080p.WEB-DL.x264-ONE', 'Show.S03.1080p.WEB-DL.x264-PACK']))
    expect(r.rows.every((x) => x.ok)).toBe(true)
  })

  it('season: pack size is judged per episode (10 episodes: 4.5–36 GB)', () => {
    const at = (bytes: number) => run([rel('Show.S03.1080p.WEB-DL.x264-PACK', bytes, 50)], { target: season(3), seasonEpisodes: { 3: 10 }, ...ep45 }).best !== null
    expect(at(4.5 * GB)).toBe(true)
    expect(at(4.5 * GB - 10)).toBe(false)
    expect(at(36 * GB)).toBe(true)
    expect(at(36 * GB + 10)).toBe(false)
  })

  it('a copy’s size is judged against the length of the episodes it holds, not the show’s usual one (Kaamelott)', () => {
    // Season 1: 100 episodes of 4 minutes; season 6: 9 episodes of 45. The show's usual length says 40.
    const minutes = (count: number, each: number) => Object.fromEntries(Array.from({ length: count }, (_, i) => [i + 1, each]))
    const opts = { seasonEpisodes: { 1: 100, 6: 9 }, episodeMinutes: { 1: minutes(100, 4), 6: minutes(9, 45) }, runtimeMinutes: 40 }
    const takes = (name: string, bytes: number, target: GrabTarget, extra = {}) => run([rel(name, bytes, 50)], { target, ...opts, ...extra }).best !== null
    const show: GrabTarget = { kind: 'show', tmdbId: 7 }
    // Season 1 at 1080p: 40 to 320 MB an episode.
    expect(takes('Show.S01.1080p.BluRay.x265-A', 17.2 * GB, season(1))).toBe(true)
    expect(takes('Show.S01.1080p.BluRay.x265-A', 100 * GB, season(1))).toBe(false)
    expect(takes('Show.S01E02.1080p.BluRay.x265-A', 170 * MB, episode(1, 2))).toBe(true)
    expect(takes('Show.S06.1080p.BluRay.x265-A', 9 * GB, season(6))).toBe(true)
    // The whole show: 805 minutes, so at most 64.4 GB.
    expect(takes('Show.INTEGRALE.1080p.BluRay.x264-A', 40 * GB, show)).toBe(true)
    expect(takes('Show.INTEGRALE.1080p.BluRay.x264-A', 90 * GB, show)).toBe(false)
    // No length for the season's episodes: the usual one stands in.
    expect(takes('Show.S01.1080p.BluRay.x265-A', 17.2 * GB, season(1), { episodeMinutes: { 1: {} } })).toBe(false)
  })

  it('season: 6.4 GB episodes of 100 minutes (64 MB/min) are taken when nothing smaller fits (Inspector Morse, audit #227)', () => {
    const pack = rel('Inspector.Morse.S03.1080p.WEB.H264-CBFM', 3 * 6.4 * GB, 40)
    const thin = rel('Inspector.Morse.S03.1080p.WEB.x265-MeGusta', 3 * 0.9 * GB, 3)
    const r = run([thin, pack], { target: season(3), seasonEpisodes: { 3: 3 }, runtimeMinutes: 100 })
    expect(r.best?.release.title).toBe(pack.title)
  })

  it('season: without episode counts a pack cannot be judged, so Auto skips it', () => {
    const r = run([rel('Show.S03.1080p.WEB-DL.x264-PACK', 10 * GB, 50)], { target: season(3), ...ep45 })
    expect(r.best).toBeNull()
    expect(r.rows).toHaveLength(1)
    // With no runtime at all there is no size filter, so counts are not needed.
    expect(run([rel('Show.S03.1080p.WEB-DL.x264-PACK', 10 * GB, 50)], { target: season(3), runtimeMinutes: null }).best).not.toBeNull()
  })

  it('season: a multi-season pack or complete series covers it too, and the score orders them with the pack for that season alone', () => {
    const counts = { 1: 10, 2: 10, 3: 10, 4: 10, 5: 10 }
    const exact = rel('Show.S03.1080p.WEB-DL.x264-EXACT', 12 * GB, 500)
    const multi = rel('Show.S01-S05.1080p.WEB-DL.x264-MULTI', 40 * GB, 20)
    const complete = rel('Show.Complete.Series.1080p.WEB-DL.x264-ALL', 60 * GB, 20)
    const r = run([multi, complete, exact], { target: season(3), seasonEpisodes: counts, ...ep45 })
    expect(r.rows[0]?.release.title).toBe(exact.title)
    expect(titles(r)).toHaveLength(3)
    const sharedMulti = rel('Show.S01-S05.1080p.WEB-DL.x264-MULTI', 40 * GB, 5000)
    expect(run([sharedMulti, exact], { target: season(3), seasonEpisodes: counts, ...ep45 }).best?.release.title).toBe(sharedMulti.title)
  })

  it('show: lists every pack of the show, ordered by score, and leaves single episodes out', () => {
    const counts = { 1: 8, 2: 10, 3: 10 }
    const r = run(
      [
        rel('Show.S01.1080p.WEB-DL.x264-ONE', 4 * GB, 500),
        rel('Show.S01-S03.1080p.WEB-DL.x264-MULTI', 60 * GB, 50),
        rel('Show.S01E03.1080p.WEB-DL.x264-EP', 1 * GB, 500)
      ],
      { target: { kind: 'show', tmdbId: 7 }, seasonEpisodes: counts, ...ep45 }
    )
    expect(titles(r)).toEqual(['Show.S01.1080p.WEB-DL.x264-ONE', 'Show.S01-S03.1080p.WEB-DL.x264-MULTI'])
  })

  it('a movie target drops TV releases', () => {
    const r = run([rel('Film.2020.1080p.WEB-DL.x264-A', 3 * GB, 50), rel('Show.S01E01.1080p.WEB-DL.x264-B', 3 * GB, 50)])
    expect(titles(r)).toEqual(['Film.2020.1080p.WEB-DL.x264-A'])
  })

  it('a TV target drops names with no season information', () => {
    const r = run([rel('Show.2020.1080p.WEB-DL.x264-A', 1 * GB, 50)], { target: episode(1, 1), ...ep45 })
    expect(r.rows).toHaveLength(0)
  })
})

describe('music', () => {
  const album: GrabTarget = { kind: 'album', albumId: 'a' }
  const song: GrabTarget = { kind: 'song', recordingId: 'r', albumId: 'a' }
  const music = (releases: RawRelease[], s: Settings = settings(), target: GrabTarget = album) =>
    rank({ target, releases, settings: s, runtimeMinutes: null, downloadedNames: new Set() })
  const customMusic = (m: Partial<Settings['quality']['music']>) => settings({ music: { mode: 'custom', ...m } })

  const mp3 = rel('Linkin Park - Meteora (2003) [MP3 320]', 90 * MB, 30)
  const flac = rel('Linkin Park - Meteora (2003) [FLAC]', 300 * MB, 200)

  describe('a name that states no format', () => {
    const plain = (mb: number, seeders = 200) => rel('Linkin Park - Meteora (2003)', mb * MB, seeders)
    const guessed = (releases: RawRelease[], s: Settings = settings()) =>
      rank({ target: album, releases, settings: s, runtimeMinutes: null, musicSeconds: () => 2400, downloadedNames: new Set() })

    it('comes after every copy that states one, and needs the person’s say', () => {
      const r = guessed([plain(96), mp3])
      expect(r.best?.release.title).toBe(mp3.title)
      expect(guessed([plain(96)]).rows[0]).toMatchObject({ askFirst: true, row: { qualityLabel: '', guessedMusic: 'mp3_320' } })
    })

    it('a risky copy is not offered', () => {
      expect(guessed([plain(96, 1)]).rows[0]?.askFirst).toBe(false)
    })

    it('follows the formats the settings accept, and keeps the guess on the row either way', () => {
      const flacOnly = customMusic({ allowLossless: true, rank: ['flac'] })
      const mp3Only = customMusic({ allowLossless: true, rank: ['mp3_320'] })
      const asks = (mb: number, s?: Settings) => guessed([plain(mb)], s).rows[0]
      expect(asks(96, flacOnly)).toMatchObject({ askFirst: false, row: { guessedMusic: 'mp3_320' } })
      expect(asks(280, flacOnly)).toMatchObject({ askFirst: true, row: { guessedMusic: 'flac' } })
      expect(asks(280, mp3Only)).toMatchObject({ askFirst: false, row: { guessedMusic: 'flac' } })
      // Without lossless it becomes MP3.
      expect(asks(280)).toMatchObject({ askFirst: true, row: { guessedMusic: 'flac' } })
    })
  })

  it('prefers MP3 320 over FLAC even with far fewer seeders', () => {
    expect(music([flac, mp3]).best?.release.title).toBe(mp3.title)
  })

  it('V0 counts as MP3 320 and says so', () => {
    const v0 = rel('Linkin Park - Meteora [2003] [V0]', 85 * MB, 30)
    const r = music([v0])
    expect(r.best).not.toBeNull()
    expect(r.rows[0]?.row.qualityLabel).toBe('MP3 320')
  })

  it('AAC 256 is as welcome as MP3 320; the smaller of two in a band wins', () => {
    const aac = rel('Linkin Park - Meteora (2003) AAC 256', 70 * MB, 30)
    expect(music([mp3, aac]).best?.release.title).toBe(aac.title)
    expect(music([mp3, aac]).rows[0]?.row.qualityLabel).toBe('AAC 256')
  })

  it('accepts FLAC when no preferred copy exists, and says it becomes MP3 320', () => {
    const r = music([flac])
    expect(r.best?.release.title).toBe(flac.title)
    expect(r.rows[0]?.row).toMatchObject({ qualityLabel: 'FLAC (lossless)', becomesMp3: true, media: 'music', languages: null, languageGuess: null, missingMust: [] })
  })

  it('FLAC beats a lossy copy below the preferred bitrates', () => {
    const low = rel('Linkin Park - Meteora (2003) [MP3 192]', 50 * MB, 200)
    expect(music([low, flac]).best?.release.title).toBe(flac.title)
    expect(music([low]).best?.release.title).toBe(low.title)
  })

  it('never goes below 192 kbps', () => {
    const b191 = rel('Linkin Park - Meteora (2003) [MP3 160]', 40 * MB, 200)
    const b192 = rel('Linkin Park - Meteora (2003) [MP3 192]', 40 * MB, 200)
    expect(music([b191]).best).toBeNull()
    expect(music([b191]).rows).toHaveLength(1)
    expect(music([b192]).best).not.toBeNull()
    expect(music([rel('Linkin Park - Meteora [2003] MP3 V2', 40 * MB, 200)]).best).toBeNull()
  })

  it('a name with no recognisable format is listed but never picked', () => {
    const r = music([rel('Linkin Park - Meteora (2003)', 90 * MB, 200)])
    expect(r.best).toBeNull()
    expect(r.rows).toHaveLength(1)
  })

  it('same trust rules as movies: 5 seeders minimum, bands, then smaller', () => {
    expect(music([rel('Artist - Album (2003) [MP3 320]', 90 * MB, 4)]).best).toBeNull()
    expect(music([rel('Artist - Album (2003) [MP3 320]', 90 * MB, 5)]).best).not.toBeNull()
    const lowBandSmall = rel('Artist - Album (2003) [MP3 320] small', 80 * MB, 19)
    const highBandBig = rel('Artist - Album (2003) [MP3 320] big', 95 * MB, 20)
    expect(music([lowBandSmall, highBandBig]).best?.release.title).toBe(highBandBig.title)
    const a = rel('Artist - Album (2003) [MP3 320] a', 95 * MB, 90)
    const b = rel('Artist - Album (2003) [MP3 320] b', 80 * MB, 25)
    expect(music([a, b]).best?.release.title).toBe(b.title)
  })

  it('applies no runtime size limit', () => {
    const r = rank({ target: song, releases: [rel('Linkin Park - Numb [MP3 320]', 7 * MB, 50)], settings: settings(), runtimeMinutes: 3, downloadedNames: new Set() })
    expect(r.best).not.toBeNull()
  })

  describe('Allow lossless (FLAC)', () => {
    it('ticked and FLAC ranked first: FLAC wins and stays FLAC', () => {
      const s = customMusic({ allowLossless: true, rank: ['youtubeMusic', 'flac', 'mp3_320'] })
      const r = music([mp3, flac], s)
      expect(r.best?.release.title).toBe(flac.title)
      expect(r.rows[0]?.row.becomesMp3).toBe(false)
    })

    it('ticked but MP3 ranked first: MP3 still wins, FLAC no longer becomes MP3', () => {
      const s = customMusic({ allowLossless: true, rank: ['youtubeMusic', 'mp3_320', 'flac'] })
      const r = music([flac, mp3], s)
      expect(r.best?.release.title).toBe(mp3.title)
      expect(r.rows.find((x) => x.release === flac)?.row.becomesMp3).toBe(false)
    })

    it('not ticked: FLAC ranked first changes nothing', () => {
      const s = customMusic({ allowLossless: false, rank: ['flac', 'mp3_320'] })
      expect(music([flac, mp3], s).best?.release.title).toBe(mp3.title)
      expect(music([flac], s).rows[0]?.row.becomesMp3).toBe(true)
    })

    it('ignored while the mode is Use defaults', () => {
      const s = settings({ music: { mode: 'default', allowLossless: true, rank: ['flac', 'mp3_320'] } })
      expect(music([flac, mp3], s).best?.release.title).toBe(mp3.title)
      expect(music([flac], s).rows[0]?.row.becomesMp3).toBe(true)
    })
  })

  it('marks downloaded raw names', () => {
    const r = rank({ target: album, releases: [mp3], settings: settings(), runtimeMinutes: null, downloadedNames: new Set([mp3.title]) })
    expect(r.rows[0]?.row.downloaded).toBe(true)
  })
})

describe('audio language', () => {
  const GOOD = 3 * GB
  const plain = rel('Film.2020.1080p.WEB-DL.x264-A', GOOD, 200)
  const french = rel('Film.2020.FRENCH.1080p.WEB-DL.x264-B', GOOD, 200)
  const multi = rel('Film.2020.MULTi.1080p.WEB-DL.x264-C', GOOD, 200)
  const vostfr = rel('Film.2020.VOSTFR.1080p.WEB-DL.x264-D', GOOD, 200)
  const german = rel('Film.2020.GERMAN.1080p.WEB-DL.x264-E', GOOD, 200)
  const withAudio = (audio: AudioPreference): Settings => {
    const s = settings()
    s.languages = { ...s.languages, audio: [{ lang: audio, need: 'must' }], playsFirst: audio }
    return s
  }
  const best = (pool: RawRelease[], audio: AudioPreference, originalLanguage: string | null = 'en') =>
    run(pool, { settings: withAudio(audio), originalLanguage }).best?.release.title

  it('Original version, English film: a French dub loses to a copy that does not say, whatever its size', () => {
    expect(best([french, plain], 'original')).toBe(plain.title)
    expect(best([rel('Film.2020.FRENCH.1080p.WEB-DL.x264-S', 1.5 * GB, 400), rel('Film.2020.1080p.WEB-DL.x264-A', 5 * GB, 100)], 'original')).toBe('Film.2020.1080p.WEB-DL.x264-A')
  })

  it('Original version, French film: the FRENCH copy is the original sound', () => {
    expect(best([plain, french], 'original', 'fr')).toBe(french.title)
  })

  it('Original version keeps VOSTFR (original sound, French subtitles) ahead of a dub', () => {
    expect(best([french, vostfr], 'original')).toBe(vostfr.title)
  })

  it('French: a FRENCH copy beats a copy that does not say, even a lot bigger and less shared', () => {
    expect(best([plain, rel('Film.2020.FRENCH.1080p.WEB-DL.x264-B', 4.5 * GB, 60)], 'fr')).toBe('Film.2020.FRENCH.1080p.WEB-DL.x264-B')
  })

  it('French: MULTi beats a copy that does not say, and FRENCH beats MULTi', () => {
    expect(best([plain, multi], 'fr')).toBe(multi.title)
    expect(best([multi, french], 'fr')).toBe(french.title)
  })

  it('French: VOSTFR is not French sound', () => {
    expect(best([vostfr, multi], 'fr')).toBe(multi.title)
  })

  it('German: a GERMAN copy wins; neither a French one nor one that does not say is taken', () => {
    expect(best([plain, german], 'de')).toBe(german.title)
    expect(best([french, plain], 'de')).toBeUndefined()
  })

  it('Original version with MULTi: mildly ahead of a silent copy, behind a copy that spells the original out', () => {
    expect(best([plain, multi], 'original')).toBe(multi.title)
    const english = rel('Film.2020.ENGLISH.1080p.WEB-DL.x264-F', GOOD, 200)
    expect(best([multi, english], 'original')).toBe(english.title)
  })

  it('does nothing when the original language is not known', () => {
    expect(best([french, plain], 'original', null)).toBe(french.title)
  })

  it('is part of the order Interactive shows, not only of Best match', () => {
    const r = run([french, plain, german], { settings: withAudio('original'), originalLanguage: 'en' })
    expect(titles(r)[0]).toBe(plain.title)
  })

  it('never lifts a copy over a hard limit: a wanted-language copy that is too big is still out', () => {
    const huge = rel('Film.2020.FRENCH.1080p.WEB-DL.x264-H', 10 * GB, 300)
    expect(best([huge, multi], 'fr')).toBe(multi.title)
  })

  it('Auto never takes a copy clearly in another language; the list keeps it, and says what it speaks', () => {
    const r = run([french], { settings: withAudio('original'), originalLanguage: 'en' })
    expect(r.best).toBeNull()
    expect(r.rows.map((x) => [x.release.title, x.ok, x.missing])).toEqual([[french.title, false, ['en']]])
    expect(r.wrongLanguages).toEqual(['fr'])
  })

  it('a copy whose name says Hindi is not taken when English is a must (RRR, audit 2026-12-12)', () => {
    const hindi = rel('RRR (2022) - 1080p HDRip - [Hindi (Line Aud) - x264 - AAC -2', 2.4 * GB, 9, 'Knaben')
    const r = run([hindi], { settings: withAudio('en'), originalLanguage: 'te' })
    expect(r.best).toBeNull()
    expect(r.rows[0]!.row.missingMust).toEqual(['en'])
    expect(r.wrongLanguages).toEqual(['hi'])
  })

  it('a MULTi or Dual copy that lists its languages is refused when the wanted one is not among them', () => {
    const boot = rel('Film (2020) 1080p H 264 Dual GER ENG theater version (someone)', GOOD, 200)
    const vfi = rel('Film.2020.MULTI.VFI.1080p.BluRay.x265-B', 2 * GOOD, 20)
    expect(best([boot, vfi], 'fr', 'de')).toBe(vfi.title)
    expect(run([boot], { settings: withAudio('fr'), originalLanguage: 'de' }).rows[0]!.row.missingMust).toEqual(['fr'])
    expect(best([boot], 'original', 'de')).toBe(boot.title)
  })

  it('a MULTi copy naming only one other language, or naming none, is never refused for language', () => {
    expect(best([rel('Film.2020.MULTi.GERMAN.1080p.WEB-DL.x264-M', GOOD, 200)], 'fr')).toBe('Film.2020.MULTi.GERMAN.1080p.WEB-DL.x264-M')
    expect(best([multi], 'de')).toBe(multi.title)
  })

  it('a copy that does not say is left when nothing hints at the must-have dub, and offered as lacking it', () => {
    const r = run([plain], { settings: withAudio('fr'), originalLanguage: 'en' })
    expect(r.best).toBeNull()
    expect(r.rows.map((x) => [x.ok, x.missing])).toEqual([[false, ['fr']]])
    // Only what a copy is known to lack hides it from the list's language filter.
    expect(r.rows[0]!.row.missingMust).toEqual([])
    const dual = rel('Film.2020.Dual.Audio.1080p.WEB-DL.x264-U', GOOD, 200)
    expect(best([dual], 'fr', 'ja')).toBeUndefined()
    expect(best([dual], 'en', 'ja')).toBe(dual.title)
  })

  it('a copy that does not say is taken for the original, for the language of its site, and when the original is unknown', () => {
    expect(best([plain], 'original', 'ja')).toBe(plain.title)
    expect(best([{ ...plain, siteLanguage: 'fr' }], 'fr')).toBe(plain.title)
    expect(best([plain], 'fr', null)).toBe(plain.title)
  })

  it('names nothing when a copy fails another limit too, or when another copy will do', () => {
    const tooBig = rel('Film.2020.FRENCH.1080p.WEB-DL.x264-H', 10 * GB, 300)
    expect(run([tooBig], { settings: withAudio('original'), originalLanguage: 'en' }).wrongLanguages).toEqual([])
    expect(run([french, plain], { settings: withAudio('original'), originalLanguage: 'en' }).wrongLanguages).toEqual([])
  })

  it('what the copy’s page says it speaks counts when the name says nothing, and shows in the list', () => {
    const dub = { ...plain, audioLanguages: ['en'] }
    const r = run([dub], { settings: withAudio('original'), originalLanguage: 'ja' })
    expect(r.best).toBeNull()
    expect(r.wrongLanguages).toEqual(['en'])
    expect(r.rows[0]!.row.languages).toEqual(['en'])
    const japanese = { ...plain, audioLanguages: ['ja'] }
    expect(run([japanese], { settings: withAudio('original'), originalLanguage: 'ja' }).rows[0]!.row.languages).toEqual(['ja'])
  })

  it('a name that states its sound wins over what the page says', () => {
    const named = { ...french, audioLanguages: ['en'] }
    const r = run([named], { settings: withAudio('fr'), originalLanguage: 'en' })
    expect(r.best?.release.title).toBe(french.title)
    expect(r.rows[0]!.row.languages).toEqual(['fr'])
  })
})

describe('near miss: nothing fits, one copy with the wanted sound comes close (Bojack Unbound, 51 min, Japanese film)', () => {
  const jaIt = rel('Dragon Ball Z: Bojack Unbound [JA - IT] (AMZN WebRip 1080p x264 E-AC-3)', 1.8 * GB, 3, 'Nyaa')
  const frJa = rel('[MKV] Dragon Ball Z - Movie 9 - Bojack Unbound [FR-JA] [DVD Remux]', 2.9 * GB, 0, 'Nyaa')
  const dub = rel('Dragon.Ball.Z.Bojack.Unbound.1993.ENG.1080p.BluRay.x264-DUB', 2 * GB, 80, '1337x')
  // The saved default: Original version.
  const bojack = (pool: RawRelease[]) => run(pool, { settings: settings(), originalLanguage: 'ja', runtimeMinutes: 51 })

  it('the Japanese-Italian copy with 3 sharers is offered, naming its few sharers and its Italian track', () => {
    const r = bojack([dub, jaIt, frJa])
    expect(r.best).toBeNull()
    expect(r.nearMiss?.row.release.title).toBe(jaIt.title)
    expect(r.nearMiss?.nearMiss).toEqual({ language: 'ja', fewSharers: true, tooBig: false, extraLanguages: ['it'] })
    // Interactive: the close copy sits above the English dub.
    expect(titles(r).indexOf(jaIt.title)).toBeLessThan(titles(r).indexOf(dub.title))
  })

  it('a copy nobody shares is never offered', () => {
    expect(bojack([frJa, dub]).nearMiss).toBeNull()
    expect(bojack([{ ...jaIt, seeders: 0 }]).nearMiss).toBeNull()
  })

  it('a copy above the size window is offered when its sound fits; one under it is not', () => {
    const page = { ...rel('Bojack.Unbound.1993.1080p.BluRay.HEVC-GRP', 4.2 * GB, 40, '1337x'), audioLanguages: ['en', 'ja'] }
    expect(bojack([page]).nearMiss?.nearMiss).toEqual({ language: 'ja', fewSharers: false, tooBig: true, extraLanguages: ['en'] })
    expect(bojack([{ ...page, sizeBytes: 100 * MB }]).nearMiss).toBeNull()
  })

  it('a copy whose sound is unknown is never offered', () => {
    expect(bojack([rel('Bojack.Unbound.1993.1080p.BluRay.x264-GRP', 1.8 * GB, 3)]).nearMiss).toBeNull()
  })

  it('no offer when a copy may be taken', () => {
    const good = rel('Bojack.Unbound.1993.JPN.1080p.BluRay.x264-GRP', 1.8 * GB, 40)
    expect(bojack([jaIt, good]).nearMiss).toBeNull()
  })
})

describe("A user's Dune: Part Two list (Original version, English film, 166 min)", () => {
  const stated = rel('Dune.Part.Two.2024.ITA.ENG.1080p.BluRay.x265-GRP', 3.3 * GB, 40, '1337x')
  const plain = rel('Dune.Part.Two.2024.1080p.WEB-DL.x264-GRP', 2 * GB, 300, 'LimeTorrents')
  const guessed = rel('Dune.Part.Two.2024.1080p.WEB-DL-GRP', 1.3 * GB, 40, '1337x')
  const pool = [stated, plain, guessed]
  const ranked = (codecProfile: Settings['quality']['video']['codecProfile']) =>
    run(pool, { settings: customVideo({ codecProfile }), runtimeMinutes: 166, originalLanguage: 'en' })
  const score = (r: ReturnType<typeof run>, t: RawRelease) => r.rows.find((x) => x.release.title === t.title)!.score

  it('Default: the well-shared 2 GB H.264 copy wins; saying the language earns nothing', () => {
    const r = ranked('default')
    expect(r.best?.release.title).toBe(plain.title)
    expect(titles(r).indexOf(stated.title)).toBeGreaterThan(titles(r).indexOf(plain.title))
    // The spoken language is a tiebreak at most: it never outweighs format, size and sharers.
    expect(score(r, plain)).toBeGreaterThan(score(r, stated))
  })

  it('Prefer storage efficiency: the 2 GB H.264 copy still edges out the 3.3 GB HEVC one (HEVC +1 is cancelled by 3.3 vs 2 GB and 40 vs 300 sharers); the 1.3 GB copy is under the 10 MB/min floor, so Auto never takes it', () => {
    const r = ranked('preferStorage')
    expect(r.best?.release.title).toBe(plain.title)
    expect(score(r, plain)).toBeGreaterThan(score(r, stated))
    // The two stay within a whisker of each other: the language no longer decides it.
    expect(score(r, plain) - score(r, stated)).toBeLessThan(0.1)
    expect(titles(r).at(-1)).toBe(guessed.title)
  })
})

describe('guessed format', () => {
  const silentSmall = 'Film.2020.1080p.WEB-DL-GRP' // 1.5 GB for 2 h: guessed HEVC
  const silentBig = 'Film.2020.1080p.WEB-DL-BIG' // 6 GB for 2 h: guessed H.264
  const h264 = 'Film.2020.1080p.WEB-DL.x264-NAMED'
  const hevc = 'Film.2020.1080p.WEB-DL.x265-NAMED'
  const pick = (codecProfile: Settings['quality']['video']['codecProfile'], pool: RawRelease[]) => run(pool, { settings: customVideo({ codecProfile }) })

  it('puts the guess on the row, and never on a copy that names its format', () => {
    const r = run([rel(silentSmall, 1.5 * GB, 100), rel(silentBig, 6 * GB, 100), rel(h264, 3 * GB, 100)])
    const by = (t: string) => r.rows.find((x) => x.release.title === t)!.row
    expect(by(silentSmall).guessedCodec).toEqual({ codec: 'hevc', confidence: 'high' })
    expect(by(silentBig).guessedCodec).toEqual({ codec: 'h264', confidence: 'high' })
    expect(by(h264).guessedCodec).toBeNull()
    expect(by(h264).codec).toBe('h264')
  })

  it('Default: a guessed HEVC copy counts a little as HEVC, never as much as a named one', () => {
    const named = run([rel(hevc, 1.5 * GB, 100), rel(h264, 6 * GB, 100)])
    const guessed = run([rel(silentSmall, 1.5 * GB, 100), rel(h264, 6 * GB, 100)])
    const score = (r: ReturnType<typeof run>, t: string) => r.rows.find((x) => x.release.title === t)!.score
    expect(score(guessed, silentSmall)).toBeGreaterThan(score(named, hevc))
    expect(guessed.best?.release.title).toBe(silentSmall)
    // Still only a guess: Auto asks before taking it, and the confirmed copy is the fallback.
    expect(guessed.best?.askFirst).toBe(true)
    expect(guessed.safe?.release.title).toBe(h264)
  })

  it('every profile treats a copy that names no format as unsure: the guess orders, the question decides', () => {
    for (const profile of ['default', 'preferStorage'] as const) {
      const r = pick(profile, [rel(silentSmall, 1.5 * GB, 100), rel(silentBig, 6 * GB, 100), rel(h264, 3 * GB, 100)])
      const by = (t: string) => r.rows.find((x) => x.release.title === t)!
      expect(by(silentSmall).askFirst).toBe(true)
      expect(by(silentBig).askFirst).toBe(true)
      expect(by(h264).askFirst).toBe(false)
      expect(r.best).not.toBeNull()
      expect(r.safe?.release.title).toBe(h264)
    }
  })

  it('HEVC only: a copy guessed HEVC is a pick Auto asks about; a copy guessed H.264 or unguessable is left out', () => {
    const r = pick('storage', [rel(silentSmall, 1.5 * GB, 100), rel(silentBig, 6 * GB, 100), rel('Film.2020.1080p.WEB-DL-MID', 3 * GB, 100)])
    expect(r.best?.release.title).toBe(silentSmall)
    expect(r.best?.askFirst).toBe(true)
    expect(r.safe).toBeNull()
    expect(r.rows.map((x) => x.release.title).slice(1).sort()).toEqual(['Film.2020.1080p.WEB-DL-BIG', 'Film.2020.1080p.WEB-DL-MID'])
  })

  it('HEVC only: a named HEVC copy is the safe one, whatever the guessed copy scores', () => {
    const r = pick('storage', [rel(silentSmall, 1.2 * GB, 400), rel(hevc, 3 * GB, 40)])
    expect(r.best?.release.title).toBe(silentSmall)
    expect(r.best?.askFirst).toBe(true)
    expect(r.safe?.release.title).toBe(hevc)
  })

  it('H.264 only: a copy guessed H.264 and one we cannot guess are unsure, a copy guessed HEVC is out', () => {
    const r = pick('compatibility', [rel(silentBig, 6 * GB, 100), rel(silentSmall, 1.5 * GB, 100), rel('Film.2020.1080p.WEB-DL-MID', 3 * GB, 100)])
    const by = (t: string) => r.rows.find((x) => x.release.title === t)!
    expect(by(silentBig).askFirst).toBe(true)
    expect(by('Film.2020.1080p.WEB-DL-MID').askFirst).toBe(true)
    expect(by(silentSmall).askFirst).toBe(false)
    expect(r.best?.release.title).not.toBe(silentSmall)
    expect(r.safe).toBeNull()
  })

  it('H.264 only: a named H.264 copy is the confirmed one', () => {
    const r = pick('compatibility', [rel(silentBig, 6 * GB, 100), rel(h264, 3 * GB, 100)])
    expect(r.safe?.release.title).toBe(h264)
  })

  it('a guessed copy never lifts a hard limit: too few sharers or too big is still out', () => {
    expect(pick('storage', [rel(silentSmall, 1.5 * GB, 3)]).best).toBeNull()
    expect(pick('storage', [rel('Film.2020.1080p.WEB-DL-HUGE', 10 * GB, 300)]).best).toBeNull()
  })

  it('a named copy that fits is its own safe pick', () => {
    const r = pick('storage', [rel(hevc, 2 * GB, 100)])
    expect(r.best?.release.title).toBe(hevc)
    expect(r.best?.askFirst).toBe(false)
    expect(r.safe).toBe(r.best)
  })
})

describe('Interactive filters: ranked for the wants instead of the saved settings', () => {
  // A 2 h English film; saved: 1080p, Original version. 4K window: 3.6 … 21.6 GB.
  const plain = rel('Film.2020.1080p.WEB-DL.x264-A', 3 * GB, 200)
  const uhd = rel('Film.2020.2160p.WEB-DL.HDR.x265-B', 12 * GB, 40)
  const french = rel('Film.2020.FRENCH.1080p.WEB-DL.x264-C', 3 * GB, 30)
  const german = rel('Film.2020.GERMAN.1080p.WEB-DL.x264-D', 3 * GB, 300)
  const pool = [plain, uhd, french, german]
  const ranked = (wants?: RankInput['wants']) => run(pool, { originalLanguage: 'en', ...(wants ? { wants } : {}) })

  it('4K picked for this list makes the 4K copy the best match', () => {
    expect(ranked().best?.release).toBe(plain)
    const r = ranked({ resolution: '2160p', spoken: null })
    expect(r.best?.release).toBe(uhd)
    expect(r.rows.find((x) => x.release === uhd)?.row.resolution).toBe('2160p')
  })

  it('French picked for this list makes the French copy the best match, and marks the ones clearly in another language', () => {
    const r = ranked({ resolution: null, spoken: [{ lang: 'fr', need: 'must' }] })
    expect(r.best?.release).toBe(french)
    const missing = (x: RawRelease) => r.rows.find((y) => y.release === x)?.row.missingMust
    // German says it is German: clearly not French. A name that says nothing might still be French.
    expect([missing(german), missing(plain), missing(french)]).toEqual([['fr'], [], []])
  })

  it('a nice-to-have language lifts the copy that has it, without hiding the others', () => {
    const multi = rel('Film.2020.MULTi.1080p.WEB-DL.x264-E', 3 * GB, 150)
    const r = run([plain, multi], { originalLanguage: 'en', wants: { resolution: null, spoken: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }] } })
    expect(r.best?.release).toBe(multi)
    expect(r.rows.every((x) => x.row.missingMust.length === 0)).toBe(true)
  })

  it('back to the defaults (Any on both) is the saved ranking again', () => {
    expect(titles(ranked({ resolution: null, spoken: null }))).toEqual(titles(ranked()))
    expect(ranked({ resolution: null, spoken: null }).best?.release).toBe(plain)
  })
})

describe('1080p above 60 MB/min: allowed up to 80, taken only when nothing smaller passes', () => {
  // 2 h film: 60 MB/min = 7.2 GB, 80 MB/min = 9.6 GB.
  const big = rel(M1080('x264-BIG'), 7800 * MB, 900)
  const normal = rel(M1080('x264-NORMAL'), 6 * GB, 12)

  it('a 65 MB/min copy is taken when it is the only one', () => {
    expect(run([big]).best?.release.title).toBe(big.title)
  })

  it('a 50 MB/min copy beats a 65 MB/min copy with far more sharers, in Best match and in the list', () => {
    const r = run([big, normal])
    expect(r.best?.release.title).toBe(normal.title)
    expect(titles(r)).toEqual([normal.title, big.title])
  })

  it('a copy exactly at 60 MB/min still counts as normal size', () => {
    const edge = rel(M1080('x264-EDGE'), 7200 * MB, 12)
    expect(run([big, edge]).best?.release.title).toBe(edge.title)
  })

  it('a 65 MB/min copy still beats one that fails a hard limit', () => {
    const risky = rel(M1080('x264-RISKY'), 3 * GB, 1)
    expect(run([risky, big]).best?.release.title).toBe(big.title)
  })
})

// Gomorrah season 1, original (Italian) a must, French nice to have (weekly Auto audit 2026-12-25).
describe('MULTi with a French dub tag, the original wanted', () => {
  const season: GrabTarget = { kind: 'season', tmdbId: 1, season: 1 }
  const pick = (pool: RawRelease[]) => {
    const s = settings()
    s.languages = { ...s.languages, audio: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], playsFirst: 'original' }
    return run(pool, { target: season, settings: s, originalLanguage: 'it', runtimeMinutes: 50, seasonEpisodes: { 1: 12 } })
  }
  // Example sharer counts, not the audit's: it kept only bands (100+ and 20 to 99). With more than about 36 sharers
  // on the Italian copy, its smaller size makes it win.
  const multi = rel('Gomorra.S01.2014.MULTi.VFF.1080p.BluRay.HDLight.AC3.x265-H4S5S', 11.77 * GB, 150)
  const italian = rel('Gomorra.S01.VOSTFR.1080p.BluRay.HDLight.AC3.5.1.x265-exPM5', 7.69 * GB, 30)

  it('counts as holding the original too, so it beats a smaller Italian-only copy that far fewer people share', () => {
    expect(pick([italian, multi]).best?.release).toBe(multi)
  })

  it.each(['MULTi.VFF', 'MULTi.VF2', 'MULTi.VFQ'])('%s weighs the original like a bare MULTi', (tag) => {
    const named = rel(`Gomorra.S01.${tag}.1080p.BluRay.x265-A`, 9 * GB, 60)
    const silent = rel('Gomorra.S01.VOSTFR.1080p.BluRay.x265-B', 9 * GB, 10)
    expect(pick([silent, named]).best?.release).toBe(named)
  })

  it.each(['VFF', 'FRENCH', 'VF2'])('%s without MULTi still lacks the original', (tag) => {
    const r = pick([rel(`Gomorra.S01.${tag}.1080p.BluRay.x265-A`, 9 * GB, 300)])
    expect(r.best).toBeNull()
    expect(r.rows[0]?.missing).toEqual(['it'])
  })
})
