// The same service with the real parseTitle and rank, so a change in either shows up here.
import { beforeEach, describe, expect, it } from 'vitest'
import type { LanguageRequest, Season } from '@shared/types'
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

// SPEC › Music — Auto setup › Working out the format.
describe('music whose name states no format', () => {
  const MB = 1_000_000
  const song = { kind: 'song', recordingId: 'rec-1', albumId: 'alb-1' } as const
  const album = { kind: 'album', albumId: 'alb-1' } as const
  const single = 'Stromae - Papaoutai {2013-Single}'
  const papaoutai = (lengthMs: number | null = 232_000) => {
    h.music.albums.set('alb-1', albumView('alb-1', 'Papaoutai', [{ ...track(1, 'Papaoutai'), lengthMs }], 'Stromae'))
    h.music.songs.set('rec-1', songView('rec-1', 'Papaoutai', lengthMs, 'Stromae'))
    h.results = () => [raw(single, 40, { sizeBytes: 9.5 * MB })]
  }
  /** Ten songs of 4 minutes; the wanted song is the first, "Foreword". */
  const meteora = (first = 'Foreword', lengthMs: number | null = 240_000) => {
    const tracks = Array.from({ length: 10 }, (_, i) => ({ ...track(i + 1, i === 0 ? first : `Song ${i + 1}`), lengthMs: i === 9 ? lengthMs : 240_000 }))
    h.music.albums.set('alb-1', albumView('alb-1', 'Meteora', tracks))
    h.music.songs.set('rec-1', songView('rec-1', first, 240_000))
  }
  const names = () => h.enqueued.map((r) => (r.release.source === 'torrent' ? r.release.rawName : r.release.source))

  it('asks before taking it, and takes it once the person says so', async () => {
    papaoutai()
    expect(await h.grab.auto(song)).toMatchObject({ status: 'needsConfirm', unsure: { qualityLabel: '', guessedMusic: 'mp3_320' }, confirmed: null })
    expect(h.enqueued).toHaveLength(0)
    expect((await h.grab.auto(song, undefined, undefined, 'best')).status).toBe('queued')
    expect(names()).toEqual([single])
  })

  it.each(['best', 'confirmed'] as const)('still asks when "%s" is remembered for video', async (unsure) => {
    papaoutai()
    h.settings.quality.unsure = unsure
    expect((await h.grab.auto(song)).status).toBe('needsConfirm')
    expect(h.enqueued).toHaveLength(0)
  })

  it('takes a copy that states its format without a question, even one with fewer sharers', async () => {
    papaoutai()
    h.results = () => [raw(single, 400, { sizeBytes: 9.5 * MB }), raw('Stromae - Papaoutai (2013) [MP3 320]', 10, { sizeBytes: 9.6 * MB })]
    expect((await h.grab.auto(song)).status).toBe('queued')
    expect(names()).toEqual(['Stromae - Papaoutai (2013) [MP3 320]'])
  })

  it('takes a YouTube Music match without a question', async () => {
    papaoutai()
    h.yt.videos.set('Papaoutai', { videoId: 'v1', durationSeconds: 232 })
    expect((await h.grab.auto(song)).status).toBe('queued')
    expect(h.enqueued.map((r) => r.method)).toEqual(['ytmusic'])
  })

  it('offers nothing when the length is not known', async () => {
    papaoutai(null)
    expect((await h.grab.auto(song)).status).toBe('noMatch')
  })

  it('offers nothing the settings refuse', async () => {
    papaoutai()
    h.settings.quality.music = { ...h.settings.quality.music, mode: 'custom', allowLossless: true, rank: ['flac'] }
    expect((await h.grab.auto(song)).status).toBe('noMatch')
  })

  it('never opens the question for a search nobody started', async () => {
    papaoutai()
    expect(await h.grab.musicFallback({ title: 'Papaoutai', target: song, recordingIds: ['rec-1'] })).toEqual({ found: false, reason: 'noCopy' })
  })

  it('reckons an album over all its songs', async () => {
    meteora()
    h.results = () => [raw('Linkin Park - Meteora (2003)', 40, { sizeBytes: 97 * MB })]
    expect(await h.grab.auto(album)).toMatchObject({ status: 'needsConfirm', unsure: { guessedMusic: 'mp3_320' } })
    // The same copy, for one of its songs.
    expect(await h.grab.auto(song)).toMatchObject({ status: 'needsConfirm', unsure: { guessedMusic: 'mp3_320' } })
  })

  it('offers no album with a song of unknown length', async () => {
    meteora('Foreword', null)
    h.results = () => [raw('Linkin Park - Meteora (2003)', 40, { sizeBytes: 97 * MB })]
    expect((await h.grab.auto(album)).status).toBe('noMatch')
  })

  it.each(['Linkin Park - Meteora (Deluxe Edition)', 'Linkin Park - Meteora + Hybrid Theory', 'Linkin Park - Meteora 2CD'])('does not guess what "%s" holds', async (name) => {
    meteora()
    h.results = () => [raw(name, 40, { sizeBytes: 97 * MB })]
    expect((await h.grab.auto(album)).status).toBe('noMatch')
  })

  it('a song that names its album: guessed only when the name says "single"', async () => {
    meteora('Meteora')
    h.results = () => [raw('Linkin Park - Meteora (2003)', 40, { sizeBytes: 9.8 * MB })]
    expect((await h.grab.auto(song)).status).toBe('noMatch')
    h.results = () => [raw('Linkin Park - Meteora (Single)', 40, { sizeBytes: 9.8 * MB })]
    expect(await h.grab.auto(song)).toMatchObject({ status: 'needsConfirm', unsure: { guessedMusic: 'mp3_320' } })
  })
})

// SPEC › Quality for Auto › When nothing fits: every copy found is outside the resolution or size limits.
describe('only copies outside the resolution and size limits', () => {
  const show = { kind: 'show', tmdbId: 7 } as const
  const s1 = { kind: 'season', tmdbId: 7, season: 1 } as const
  const murder = (...seasons: Season[]) => h.tmdb.shows.set(7, { title: 'Murder, She Wrote', year: '1984', runtimeMin: 48, originalLanguage: 'en', seasons })
  const complete = raw('Murder, She Wrote 1984-1996 (Complete TV series in MP4 format)', 60, { sizeBytes: 20.55 * GB })
  const pack = (n: number, quality: string, bytes: number, sharers = 60) => raw(`Murder.She.Wrote.S0${n}.${quality}.x264-A`, sharers, { sizeBytes: bytes })

  it('whole show: one question that says what the copy misses, and the yes queues it with no new search', async () => {
    murder(season(1, 22), season(2, 22))
    h.results = () => [complete]
    const out = await h.grab.auto(show)
    expect(out).toMatchObject({ status: 'needsNearMiss', outside: { resolution: 'unstated', wanted: '1080p', tooBig: false, formatUnstated: true } })
    if (out.status !== 'needsNearMiss' || !('outside' in out)) throw new Error('no offer')
    expect(Math.round(out.outside.episodeBytes! / 1e6)).toBe(467)
    expect(h.enqueued).toHaveLength(0)
    const searches = h.searchOptions.length
    expect((await h.grab.auto(show, undefined, undefined, undefined, out.id)).status).toBe('queued')
    expect(h.searchOptions).toHaveLength(searches)
    expect(h.enqueued).toHaveLength(1)
    expect(h.enqueued[0]?.items).toHaveLength(44)
  })

  it('whole show made of season copies: still one question, and the yes queues them all', async () => {
    murder(season(1, 22), season(2, 22))
    h.results = () => [pack(1, '480p.DVDRip', 8 * GB), pack(2, '480p.DVDRip', 8 * GB)]
    const out = await h.grab.auto(show)
    expect(out).toMatchObject({ status: 'needsNearMiss', plan: { copies: 2, bytes: 16 * GB, pictures: [{ resolution: '480p', copies: 2 }], left: 0 } })
    if (out.status !== 'needsNearMiss') throw new Error('no offer')
    expect((await h.grab.auto(show, undefined, undefined, undefined, out.id)).status).toBe('queued')
    expect(h.enqueued.map((r) => r.items.length)).toEqual([22, 22])
  })

  it('season with only 1080p episodes over the size limit: one question', async () => {
    murder(season(1, 3))
    h.results = () => [1, 2, 3].map((n) => raw(`Murder.She.Wrote.S01E0${n}.1080p.BluRay.x264-A`, 20, { sizeBytes: 5 * GB }))
    expect(await h.grab.auto(s1)).toMatchObject({ status: 'needsNearMiss', plan: { copies: 3, bytes: 15 * GB, pictures: [{ resolution: '1080p', copies: 3 }], tooBig: 3, left: 0 } })
    expect(h.enqueued).toHaveLength(0)
  })

  const own = (n: number, quality: string, bytes: number | null) => raw(`Murder.She.Wrote.S01E0${n}.${quality}-A`, 60, { sizeBytes: bytes })

  it('several different copies: the offer tells of them all, and of the episode none of them has', async () => {
    murder(season(1, 4))
    h.results = () => [own(1, '1080p.BluRay.x264', 10 * GB), own(2, '720p.WEB-DL.x264', 1 * GB), own(3, 'x264', 0.5 * GB)]
    const out = await h.grab.auto(s1)
    expect(out).toEqual({
      status: 'needsNearMiss',
      title: expect.any(String),
      id: expect.any(String),
      waiting: [],
      plan: {
        copies: 3,
        bytes: 11.5 * GB,
        unsized: 0,
        wanted: '1080p',
        pictures: [
          { resolution: '1080p', copies: 1 },
          { resolution: '720p', copies: 1 },
          { resolution: null, copies: 1 }
        ],
        episodeBytes: { min: 0.5 * GB, max: 10 * GB },
        tooBig: 1,
        formatUnstated: 0,
        left: 1
      }
    })
  })

  it('a copy of unknown size is counted apart from the total', async () => {
    h.tmdb.shows.set(7, { title: 'Murder, She Wrote', year: '1984', runtimeMin: null, originalLanguage: 'en', seasons: [season(1, 2)] })
    h.results = () => [own(1, '720p.WEB-DL.x264', 1 * GB), own(2, '720p.WEB-DL.x264', null)]
    expect(await h.grab.auto(s1)).toMatchObject({ status: 'needsNearMiss', plan: { copies: 2, bytes: 1 * GB, unsized: 1, episodeBytes: null } })
  })

  it('a pack taken for some of its episodes counts their share of its size', async () => {
    murder(season(1, 4), season(2, 4))
    h.results = () => [raw('Murder.She.Wrote.S01-S02.480p.DVDRip.x264-A', 10, { sizeBytes: 4 * GB }), pack(1, '720p.WEB-DL', 4 * GB, 900)]
    expect(await h.grab.auto(show)).toMatchObject({ status: 'needsNearMiss', plan: { copies: 2, bytes: 6 * GB, left: 0 } })
  })

  it('one copy that brings only some of the episodes says how many it leaves out', async () => {
    murder(season(1, 4), season(2, 4))
    h.results = () => [pack(1, '720p.WEB-DL', 4 * GB)]
    expect(await h.grab.auto(show)).toMatchObject({ status: 'needsNearMiss', outside: { resolution: 'other' }, left: 4 })
  })

  it('a copy within the limits is taken with no question, however good the others look', async () => {
    murder(season(1, 22))
    h.results = () => [pack(1, '720p.WEB-DL', 12 * GB, 900), pack(1, '1080p.WEB-DL', 40 * GB, 10)]
    expect((await h.grab.auto(s1)).status).toBe('queued')
    expect(h.enqueued.map((r) => r.release)).toMatchObject([{ rawName: 'Murder.She.Wrote.S01.1080p.WEB-DL.x264-A' }])
  })

  it('a film: the copy nearest the wanted resolution is offered', async () => {
    h.tmdb.movies.set(1, { title: 'Charade', year: '1963', runtimeMin: 113, originalLanguage: 'en', releaseDate: '1963-12-05', notOut: false })
    h.results = () => [raw('Charade.1963.480p.DVDRip.x264-A', 80, { sizeBytes: 0.8 * GB }), raw('Charade.1963.720p.BluRay.x264-B', 40, { sizeBytes: 1.5 * GB })]
    expect(await h.grab.auto({ kind: 'movie', tmdbId: 1 })).toMatchObject({ status: 'needsNearMiss', copy: { qualityLabel: '720p' }, outside: { resolution: 'other', episodeBytes: null } })
  })

  it.each([
    ['too few sharers', pack(1, '720p.WEB-DL', 12 * GB, 2)],
    ['a likely fake: far too small', pack(1, '720p.WEB-DL', 0.4 * GB)],
    ['another title', raw('Murder.In.The.First.S01.720p.WEB-DL.x264-A', 60, { sizeBytes: 12 * GB })]
  ])('never offers a copy refused for another reason: %s', async (_why, copy) => {
    murder(season(1, 22))
    h.results = () => [copy]
    expect(await h.grab.auto(s1)).toMatchObject({ status: 'noMatch' })
  })

  it('a copy outside the limits that also lacks a must-have language is not offered as such', async () => {
    murder(season(1, 22))
    h.results = () => [pack(1, 'FRENCH.720p.WEB-DL', 12 * GB)]
    const out = await h.grab.auto(s1)
    expect(out.status === 'needsNearMiss').toBe(false)
    expect(h.enqueued).toHaveLength(0)
  })
})

// SPEC › Quality for Auto › Nothing has exactly what you asked for: a season or a show.
describe('only copies that lack a must-have spoken language, for a season or a show', () => {
  const french: LanguageRequest = { audio: [{ lang: 'fr', need: 'must' }], playsFirst: 'fr', subtitles: [] }
  const show = { kind: 'show', tmdbId: 7 } as const
  const s1 = { kind: 'season', tmdbId: 7, season: 1 } as const
  const murder = (...seasons: Season[]) => h.tmdb.shows.set(7, { title: 'Murder, She Wrote', year: '1984', runtimeMin: 48, originalLanguage: 'en', seasons })
  const copy = (what: string, bytes: number, sharers = 60) => raw(`Murder.She.Wrote.${what}.1080p.WEB-DL.H.264-A`, sharers, { sizeBytes: bytes })
  const ask = async (target: typeof show | typeof s1, languages = french) => {
    const out = await h.grab.auto(target, undefined, undefined, undefined, undefined, languages)
    if (out.status !== 'needsClosest') throw new Error(`expected the closest copies, got ${out.status}`)
    expect(out.copies).toHaveLength(1)
    return out.copies[0]!
  }

  it('several copies: the choice tells of them all, and of the episode none of them has', async () => {
    murder(season(1, 4))
    h.results = () => [copy('S01E01.ENGLISH', 1 * GB), copy('S01E02.ENGLISH', 2 * GB), copy('S01E03.GERMAN', 1.5 * GB)]
    const choice = await ask(s1)
    expect(choice).toEqual({
      id: expect.any(String),
      plan: {
        copies: 3,
        bytes: 4.5 * GB,
        unsized: 0,
        episodeBytes: { min: 1 * GB, max: 2 * GB },
        left: 1,
        qualities: [expect.stringContaining('1080p')],
        spoken: [
          { languages: ['en'], copies: 2 },
          { languages: ['de'], copies: 1 }
        ],
        guess: null,
        missing: [{ language: 'fr', copies: 3 }]
      }
    })
    expect((await h.grab.auto(s1, undefined, undefined, undefined, choice.id)).status).toBe('queued')
    expect(h.enqueued).toHaveLength(3)
  })

  it('a must-have only some copies lack is counted for those only', async () => {
    murder(season(1, 2))
    h.results = () => [copy('S01E01.ENGLISH', 1 * GB), copy('S01E02.FRENCH', 1 * GB)]
    const both: LanguageRequest = { ...french, audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'must' }] }
    const choice = await ask(s1, both)
    if (!('plan' in choice)) throw new Error('expected a plan')
    expect(choice.plan.missing).toEqual(expect.arrayContaining([{ language: 'fr', copies: 1 }, { language: 'en', copies: 1 }]))
  })

  it('a pack taken for some of its episodes counts their share of its size', async () => {
    murder(season(1, 4), season(2, 4))
    h.results = () => [copy('S01-S02.ENGLISH', 8 * GB, 10), copy('S01.ENGLISH', 4 * GB, 900)]
    expect(await ask(show)).toMatchObject({ plan: { copies: 2, bytes: 8 * GB, left: 0 } })
  })

  it('one copy that brings only some of the episodes says how many it leaves out', async () => {
    murder(season(1, 4), season(2, 4))
    h.results = () => [copy('S01.ENGLISH', 4 * GB)]
    expect(await ask(show)).toMatchObject({ copy: { languages: ['en'] }, missing: ['fr'], left: 4 })
  })
})
