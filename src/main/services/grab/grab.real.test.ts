// The same service with the real parseTitle and rank, so a change in either shows up here.
import { beforeEach, describe, expect, it } from 'vitest'
import type { Season } from '@shared/types'
import { albumView, makeHarness, raw, season, songView, track, type Harness } from '@test/helpers/grab-fakes'

const GB = 1_000_000_000
let h: Harness
beforeEach(() => {
  h = makeHarness({ real: true })
})

describe('with the real ranking', () => {
  it('picks the best 1080p movie copy within the size limits', async () => {
    h.tmdb.movies.set(1, { title: 'Dune: Part Two', year: '2024', runtimeMin: 166, releaseDate: '2024-03-01', notOut: false })
    h.results = () => [
      raw('Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.H.264-FLUX', 300, { sizeBytes: 8 * GB }),
      raw('Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.H.264-NTb', 300, { sizeBytes: 5 * GB }),
      raw('Dune.Part.Two.2024.1080p.BluRay.REMUX.AVC-GRP', 500, { sizeBytes: 40 * GB }),
      raw('Dune.2021.1080p.WEB-DL.H.264-GRP', 900, { sizeBytes: 5 * GB })
    ]
    const out = await h.grab.auto({ kind: 'movie', tmdbId: 1 })
    expect(out.status).toBe('queued')
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.H.264-NTb' })
    const list = await h.grab.list({ kind: 'movie', tmdbId: 1 })
    expect(list.rows.map((r) => r.rawName)).not.toContain('Dune.2021.1080p.WEB-DL.H.264-GRP')
    expect(list.rows[0]).toMatchObject({ best: true, rawName: 'Dune.Part.Two.2024.1080p.WEB-DL.DDP5.1.H.264-NTb' })
    expect(list.rows.filter((r) => r.best)).toHaveLength(1)
  })

  it('takes a season pack for a finished season', async () => {
    h.tmdb.shows.set(5, { title: 'The Bear', year: '2022', runtimeMin: 40, seasons: [season(2, 10)] })
    h.results = () => [
      raw('The.Bear.S02.1080p.WEB-DL.DDP5.1.H.264-NTb', 200, { sizeBytes: 12 * GB }),
      raw('The.Bear.S02E01.1080p.WEB-DL.DDP5.1.H.264-NTb', 900, { sizeBytes: 1.2 * GB })
    ]
    const out = await h.grab.auto({ kind: 'season', tmdbId: 5, season: 2 })
    expect(out.status).toBe('queued')
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'The.Bear.S02.1080p.WEB-DL.DDP5.1.H.264-NTb' })
    expect(h.enqueued[0]?.items).toHaveLength(10)
  })

  // SPEC › TV Shows — what Auto grabs: the worked examples.
  const bear = (...seasons: Season[]) => h.tmdb.shows.set(5, { title: 'The Bear', year: '2022', runtimeMin: 40, seasons })

  it('episode: a well-shared season pack beats a thinly shared copy of the episode, and only that episode is fetched', async () => {
    bear(season(2, 10))
    h.results = () => [
      raw('The.Bear.S02E03.1080p.WEB-DL.H.264-A', 15, { sizeBytes: 1.2 * GB }),
      raw('The.Bear.S02.1080p.WEB-DL.H.264-B', 300, { sizeBytes: 12 * GB })
    ]
    const target = { kind: 'episode', tmdbId: 5, season: 2, episode: 3 } as const
    expect((await h.grab.auto(target)).status).toBe('queued')
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'The.Bear.S02.1080p.WEB-DL.H.264-B' })
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([3])
    // Interactive: one list, the pack is Best match there too.
    const list = await h.grab.list(target)
    expect(list.rows.find((r) => r.id === list.bestId)?.rawName).toBe('The.Bear.S02.1080p.WEB-DL.H.264-B')
  })

  it('season: single episodes beat a pack twice their size per episode, even as ten downloads', async () => {
    bear(season(2, 10))
    h.results = () => [
      raw('The.Bear.S02.1080p.WEB-DL.H.264-B', 300, { sizeBytes: 24 * GB }),
      ...Array.from({ length: 10 }, (_, i) => raw(`The.Bear.S02E${String(i + 1).padStart(2, '0')}.1080p.WEB-DL.H.264-A`, 200, { sizeBytes: 1.2 * GB }))
    ]
    expect(await h.grab.auto({ kind: 'season', tmdbId: 5, season: 2 })).toMatchObject({ status: 'queued', downloadIds: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] })
    expect(h.enqueued.every((r) => r.items.length === 1)).toBe(true)
  })

  it('show: a complete pack as good as the season packs is one download; a thinly shared one loses to them', async () => {
    const seasons = [raw('The.Bear.S01.1080p.WEB-DL.H.264-B', 300, { sizeBytes: 9.6 * GB }), raw('The.Bear.S02.1080p.WEB-DL.H.264-B', 300, { sizeBytes: 12 * GB })]
    const complete = (sharers: number) => raw('The.Bear.Complete.Series.1080p.WEB-DL.H.264-C', sharers, { sizeBytes: 21.6 * GB })
    bear(season(1, 8), season(2, 10))
    h.results = () => [complete(300), ...seasons]
    expect(await h.grab.auto({ kind: 'show', tmdbId: 5 })).toMatchObject({ status: 'queued', downloadIds: [1] })
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'The.Bear.Complete.Series.1080p.WEB-DL.H.264-C' })
    expect(h.enqueued[0]?.items).toHaveLength(18)

    h.results = () => [complete(40), ...seasons]
    expect(await h.grab.auto({ kind: 'show', tmdbId: 5 }, 'again')).toMatchObject({ status: 'queued', downloadIds: [2, 3] })
    expect(h.enqueued.slice(1).map((r) => r.release)).toMatchObject([{ rawName: 'The.Bear.S01.1080p.WEB-DL.H.264-B' }, { rawName: 'The.Bear.S02.1080p.WEB-DL.H.264-B' }])
  })

  // SPEC › Quality for Auto › When several versions exist (#218).
  describe('several versions of a film', () => {
    const lotr = () => h.tmdb.movies.set(1, { title: 'The Lord of the Rings: The Fellowship of the Ring', year: '2001', runtimeMin: 178, releaseDate: '2001-12-19', notOut: false })
    const movie = { kind: 'movie', tmdbId: 1 } as const
    const theatrical = raw('The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.1080p.BluRay.x264-A', 900, { sizeBytes: 6 * GB, infohash: 'a'.repeat(40) })
    const theatricalToo = raw('The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.Theatrical.1080p.WEB-DL.H.264-B', 400, { sizeBytes: 5 * GB, infohash: 'b'.repeat(40) })
    const extended = raw('The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.EXTENDED.1080p.BluRay.x264-C', 300, { sizeBytes: 6.5 * GB, infohash: 'c'.repeat(40) })
    const extendedToo = raw('The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.Extended.Edition.1080p.WEB-DL.H.264-D', 200, { sizeBytes: 5.5 * GB, infohash: 'd'.repeat(40) })

    it('asks which version before anything is queued, listing the versions found with their counts', async () => {
      lotr()
      h.results = () => [theatrical, extended, theatricalToo, extendedToo]
      const out = await h.grab.auto(movie)
      expect(out).toEqual({
        status: 'needsVersion',
        title: 'The Lord of the Rings: The Fellowship of the Ring',
        versions: [
          { version: 'standard', copies: 2, quality: expect.any(String) },
          { version: 'extended', copies: 2, quality: expect.any(String) }
        ]
      })
      expect(h.enqueued).toHaveLength(0)
    })

    it('the answer takes the best copy of that version, its fallbacks stay in it, and nothing is searched again', async () => {
      lotr()
      let searches = 0
      h.results = () => (searches++, [theatrical, extended, theatricalToo, extendedToo])
      await h.grab.auto(movie)
      const asked = searches
      const out = await h.grab.auto(movie, undefined, undefined, undefined, undefined, undefined, undefined, 'extended')
      expect(out.status).toBe('queued')
      expect(searches).toBe(asked)
      // The extended copies only: the one taken and the next one tried should it fail.
      const tried = [h.enqueued[0]!.release, ...(h.enqueued[0]!.fallbacks ?? [])].map((r) => r.source === 'torrent' && r.rawName)
      expect(tried.sort()).toEqual([extended.title, extendedToo.title].sort())
    })

    it('a fresh Auto press after a later question was left unanswered asks the version again', async () => {
      lotr()
      const unsureExtended = raw('The.Lord.of.the.Rings.The.Fellowship.of.the.Ring.2001.EXTENDED.1080p-E', 900, { sizeBytes: 6.5 * GB, infohash: 'e'.repeat(40) })
      h.results = () => [theatrical, theatricalToo, unsureExtended]
      expect((await h.grab.auto(movie)).status).toBe('needsVersion')
      expect((await h.grab.auto(movie, undefined, undefined, undefined, undefined, undefined, undefined, 'extended')).status).toBe('needsConfirm')
      expect((await h.grab.auto(movie)).status).toBe('needsVersion')
      expect(h.enqueued).toHaveLength(0)
    })

    it('unlabelled and Theatrical copies are one version: no question, Auto behaves as before', async () => {
      lotr()
      h.results = () => [theatrical, theatricalToo]
      expect((await h.grab.auto(movie)).status).toBe('queued')
      const taken = h.enqueued[0]?.release
      expect(taken?.source === 'torrent' && [theatrical.title, theatricalToo.title].includes(taken.rawName)).toBe(true)
    })

    it('a season run asks too, and the answer keeps the whole plan in that version', async () => {
      bear(season(2, 2))
      h.results = () => [
        raw('The.Bear.S02.1080p.WEB-DL.H.264-B', 300, { sizeBytes: 2.4 * GB }),
        raw('The.Bear.S02.EXTENDED.1080p.WEB-DL.H.264-C', 200, { sizeBytes: 2.6 * GB })
      ]
      const target = { kind: 'season', tmdbId: 5, season: 2 } as const
      expect(await h.grab.auto(target)).toMatchObject({ status: 'needsVersion', versions: [{ version: 'standard' }, { version: 'extended' }] })
      expect(h.enqueued).toHaveLength(0)
      expect((await h.grab.auto(target, undefined, undefined, undefined, undefined, undefined, undefined, 'extended')).status).toBe('queued')
      expect(h.enqueued.map((r) => r.release)).toMatchObject([{ rawName: 'The.Bear.S02.EXTENDED.1080p.WEB-DL.H.264-C' }])
    })
  })

  it('finds a song inside an album torrent when YouTube Music has no match', async () => {
    h.music.albums.set('alb-1', albumView('alb-1', 'Meteora', [track(1, 'Foreword')]))
    h.music.songs.set('rec-1', songView('rec-1', 'Foreword'))
    h.results = () => [raw('Linkin Park - Meteora (2003) [MP3 320kbps]', 40, { sizeBytes: 90_000_000 })]
    const out = await h.grab.auto({ kind: 'song', recordingId: 'rec-1', albumId: 'alb-1' })
    expect(out.status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ method: 'torrent', release: { source: 'torrent' } })
  })

  // The bug report: Original version, 1080p. YTS's only copies of this Japanese film are the English dub, which
  // their names do not say; the YTS film page does ("English 5.1"), and the indexers put it in `audioLanguages`.
  describe('Dragon Ball Z: Bojack Unbound, Original version', () => {
    const dub = 'Dragon Ball Z Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu (1993) 1080p BRRip 5.1 x264 -YTS'
    beforeEach(() => {
      h.tmdb.movies.set(39105, { title: 'Dragon Ball Z: Bojack Unbound', year: '1993', runtimeMin: 52, originalLanguage: 'ja', releaseDate: '1993-07-10', notOut: false })
      h.tmdb.ids.set('movie:39105', { imdbId: 'tt0142238', tvdbId: null, originalTitle: 'ドラゴンボールZ 銀河ギリギリ!!ぶっちぎりの凄い奴', englishTitle: 'Dragon Ball Z: Bojack Unbound', otherTitles: ['Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu'] })
    })

    it('Auto refuses the English copy and offers it as the closest, saying it has no Japanese; the list still shows it, in English', async () => {
      h.results = () => [raw(dub, 19, { site: 'YTS', sizeBytes: 997_060_853, audioLanguages: ['en'] })]
      const target = { kind: 'movie', tmdbId: 39105 } as const
      expect(await h.grab.auto(target)).toMatchObject({ status: 'needsClosest', title: 'Dragon Ball Z: Bojack Unbound', musts: ['ja'], copies: [{ missing: ['ja'], copy: { languages: ['en'] } }] })
      expect(h.enqueued).toHaveLength(0)
      // The pages are read, YTS's film page included: the film was not made in English.
      expect(h.searchOptions.some((o) => o?.audioFromPages === 'all')).toBe(true)
      const list = await h.grab.list(target)
      expect(list.rows.map((r) => [r.rawName, r.languages])).toEqual([[dub, ['en']]])
      expect(list.bestId).toBeNull()
    })

    it('takes the same copy when its page says Japanese, and when nothing says what it speaks', async () => {
      h.results = () => [raw(dub, 19, { site: 'YTS', sizeBytes: 997_060_853, audioLanguages: ['ja'] })]
      expect((await h.grab.auto({ kind: 'movie', tmdbId: 39105 })).status).toBe('queued')
      h.enqueued.length = 0
      h.results = () => [raw(dub, 19, { site: 'YTS', sizeBytes: 997_060_853 })]
      expect((await h.grab.auto({ kind: 'movie', tmdbId: 39105 })).status).toBe('queued')
    })
  })
})
