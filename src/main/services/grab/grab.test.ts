import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { GrabTarget, LanguageRequest, ListWants, SpokenLanguage } from '@shared/types'
import type { EventMap } from '@shared/ipc/events'
import { AUTO_WAIT_MS, SEARCH_BUDGET_MS } from './search'
import { ASKED_TTL_MS } from './index'
import { addHistory, albumView, makeHarness, raw, season, songView, track, type Harness } from '@test/helpers/grab-fakes'

let h: Harness
beforeEach(() => {
  h = makeHarness()
})

const movie: GrabTarget = { kind: 'movie', tmdbId: 1 }

function dune(over: Partial<Harness['tmdb']['movies'] extends Map<number, infer V> ? V : never> = {}): void {
  h.tmdb.movies.set(1, { title: 'Dune: Part Two', year: '2024', runtimeMin: 166, releaseDate: '2024-03-01', notOut: false, ...over })
  h.tmdb.ids.set('movie:1', { imdbId: 'tt15239678', tvdbId: null, originalTitle: null })
}

describe('movie', () => {
  it.each([
    ['Japanese animation is anime', { originalLanguage: 'ja', genres: [{ id: 16, name: 'Animation' }] }, ['anime']],
    ['a live-action Japanese film is not', { originalLanguage: 'ja', genres: [{ id: 18, name: 'Drama' }] }, undefined],
    ['animation made in another language is not', { originalLanguage: 'en', genres: [{ id: 16, name: 'Animation' }] }, undefined]
  ])('says what the film is for the sites of one kind of thing: %s', async (_, over, content) => {
    dune(over)
    await h.grab.auto(movie)
    expect(h.searches[0]?.content).toEqual(content)
  })

  it('asks the indexers with title, year and ids, ranks, and queues the best copy', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300), raw('Dune.Part.Two.2024.720p.HDTV', 40)]
    const out = await h.grab.auto(movie)
    expect(out).toEqual({ status: 'queued', title: 'Dune: Part Two', downloadIds: [1] })
    expect(h.searches).toEqual([{ media: 'movie', text: 'Dune: Part Two 2024', imdbId: 'tt15239678', tmdbId: 1 }])
    expect(h.rankInputs[0]?.runtimeMinutes).toBe(166)
    const req = h.enqueued[0]!
    expect(req).toMatchObject({
      title: 'Dune: Part Two (2024)',
      media: 'movie',
      target: movie,
      method: 'torrent',
      release: { source: 'torrent', rawName: 'Dune.Part.Two.2024.1080p.WEB-DL', site: 'FakeSite' },
      items: [{ kind: 'movie', title: 'Dune: Part Two', year: 2024, tmdbId: 1, fileIndex: null }]
    })
  })

  it('queues once when the same button is pressed twice while the sites are still being asked', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
    const [first, second] = await Promise.all([h.grab.auto(movie), h.grab.auto(movie)])
    expect([first.status, second.status]).toEqual(['queued', 'alreadyQueued'])
    expect(second).toMatchObject({ title: 'Dune: Part Two' })
    expect(h.enqueued).toHaveLength(1)
    // …and the guard is released afterwards: a later press is judged by the queue alone.
    expect((await h.grab.auto(movie)).status).toBe('queued')
  })

  it('remembers the pressed target on every row it queues', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
    await h.grab.auto(movie)
    expect(h.enqueued[0]).toMatchObject({ asked: movie })
  })

  it('ranks and queues for the languages asked for this grab, the original put as the film’s own; the saved ones otherwise', async () => {
    dune({ originalLanguage: 'en' })
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
    const languages: LanguageRequest = { audio: [{ lang: 'original', need: 'must' }, { lang: 'fr', need: 'nice' }], playsFirst: 'original', subtitles: ['fr'] }
    await h.grab.auto(movie, undefined, undefined, undefined, undefined, languages)
    expect(h.rankInputs.at(-1)?.languages).toEqual(languages)
    expect(h.enqueued[0]?.languages).toEqual({ audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'nice' }], playsFirst: 'en', subtitles: ['fr'] })
    await h.grab.auto(movie)
    expect(h.rankInputs.at(-1)?.languages).toBeUndefined()
    expect(h.enqueued[1]?.languages).toEqual({ audio: [{ lang: 'en', need: 'must' }], playsFirst: 'en', subtitles: ['en'] })
  })

  it('ranks a list for the languages asked for it, and starts its filters from them', async () => {
    dune({ originalLanguage: 'en' })
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
    const spoken: SpokenLanguage[] = [{ lang: 'fr', need: 'must' }]
    const list = await h.grab.list(movie, { audio: spoken, playsFirst: 'fr', subtitles: [] })
    expect(h.rankInputs.at(-1)?.languages).toMatchObject({ playsFirst: 'fr' })
    expect(list.filters?.defaults).toEqual({ resolution: '1080p', spoken })
  })

  it('gives every spelling and group the same deadline, so one slow site cannot stretch the whole search', async () => {
    dune({ title: 'Dune : Deuxième partie' })
    h.tmdb.ids.set('movie:1', { imdbId: null, tvdbId: null, originalTitle: 'Dune: Part Two' })
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 80)]
    const before = h.clock.now
    await h.grab.list(movie)
    expect(h.searches.length).toBeGreaterThan(1)
    expect(new Set(h.searchOptions.map((o) => o?.deadlineAt))).toEqual(new Set([before + SEARCH_BUDGET_MS]))
  })

  it('uses the download method the user chose', async () => {
    dune()
    h.settings.downloadMethod = 'torrent'
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 300)]
    await h.grab.auto(movie)
    expect(h.enqueued[0]?.method).toBe('torrent')
  })

  it('also searches the original title and merges the answers without duplicates', async () => {
    dune({ title: 'Dune : Deuxième partie' })
    h.tmdb.ids.set('movie:1', { imdbId: null, tvdbId: null, originalTitle: 'Dune: Part Two' })
    const same = raw('Dune.Part.Two.2024.1080p', 80)
    h.results = (q) => (q.text.startsWith('Dune: Part') ? [same] : [same, raw('Dune.Deuxieme.partie.2024.1080p', 60)])
    await h.grab.list(movie)
    expect(h.searches.map((s) => s.text)).toEqual(['Dune : Deuxième partie 2024', 'Dune: Part Two 2024'])
    const names = h.rankInputs[0]!.releases.map((r) => r.title)
    expect(names).toEqual(['Dune.Part.Two.2024.1080p', 'Dune.Deuxieme.partie.2024.1080p'])
  })

  it('names the download after the title TMDB gave, and still searches every other name of the film', async () => {
    // "Titles and posters": a French user sees (and files) the original title; sites may know the film by any name.
    dune({ title: "Le Fabuleux Destin d'Amélie Poulain", year: '2001' })
    h.tmdb.ids.set('movie:1', { imdbId: null, tvdbId: null, originalTitle: "Le Fabuleux Destin d'Amélie Poulain", englishTitle: 'Amélie' })
    h.results = () => [raw('Amelie.2001.1080p.BluRay', 90)]
    const out = await h.grab.auto(movie)
    expect(out).toMatchObject({ status: 'queued', title: "Le Fabuleux Destin d'Amélie Poulain" })
    expect(h.enqueued[0]).toMatchObject({ title: "Le Fabuleux Destin d'Amélie Poulain (2001)", items: [{ title: "Le Fabuleux Destin d'Amélie Poulain" }] })
    expect(h.searches.map((q) => q.text)).toEqual(["Le Fabuleux Destin d'Amélie Poulain 2001", 'Amélie 2001'])
  })

  it('takes a copy named after another name TMDB lists for the film, without asking the sites for that name', async () => {
    // Dragon Ball Z: Bojack Unbound: YTS names its copy after the romanized Japanese title.
    h.tmdb.movies.set(1, { title: 'Dragon Ball Z: Bojack Unbound', year: '1993', runtimeMin: 49, releaseDate: '1993-07-10', notOut: false })
    h.tmdb.ids.set('movie:1', { imdbId: 'tt0142238', tvdbId: null, originalTitle: null, otherTitles: ['Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu'] })
    const named = 'Dragon.Ball.Z.Ginga.Giri-Giri!!.Butchigiri.no.Sugoi.Yatsu.1993.1080p.BRRip.x264-YTS'
    h.results = () => [raw(named, 19, { sizeBytes: 997_000_000 }), raw('Dragon Ball Z Broly The Legendary Super Saiyan 1993 1080p BluRay x264', 30, { sizeBytes: 997_000_000 })]
    const out = await h.grab.auto(movie)
    expect(h.searches.map((q) => q.text)).toEqual(['Dragon Ball Z: Bojack Unbound 1993'])
    expect(h.rankInputs[0]?.releases.map((r) => r.title)).toEqual([named])
    expect(out).toMatchObject({ status: 'queued' })
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: named } })
  })

  describe('the other names TMDB lists, as a second wave', () => {
    const others = [
      'Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu',
      'DRAGON BALL Z: BOJACK UNBOUND',
      'Dragon Ball Z - Bojack Unbound',
      'ドラゴンボールZ 銀河ギリギリ!!ぶっちぎりの凄い奴',
      'Dragon Ball Z: Les Mercenaires de l’espace',
      'Dragon Ball Z: Los guerreros de plata',
      'Dragon Ball Z: Freezer contraataca',
      'Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu',
      'Dragon Ball Z: Mercenari dello spazio',
      'Dragon Ball Z - Il destino dei Saiyan'
    ]
    beforeEach(() => {
      h.tmdb.movies.set(1, { title: 'Dragon Ball Z: Bojack Unbound', year: '1993', runtimeMin: 49, releaseDate: '1993-07-10', notOut: false })
      h.tmdb.ids.set('movie:1', { imdbId: 'tt0142238', tvdbId: null, originalTitle: null, otherTitles: others })
    })

    it('asks only when the main names found nothing Auto may take: at most 5, each name once, Latin script first, text sites only', async () => {
      const named = 'Dragon.Ball.Z.Les.Mercenaires.de.l.espace.1993.1080p.BluRay.x264'
      h.sites = ['FakeSite']
      h.results = (q) => (q.text.startsWith('Dragon Ball Z: Les Mercenaires') ? [raw(named, 40)] : [])
      const out = await h.grab.auto(movie)
      expect(h.searches.map((q) => q.text)).toEqual([
        'Dragon Ball Z: Bojack Unbound 1993',
        'Dragon Ball Z: Bojack Unbound',
        'Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu 1993',
        'Dragon Ball Z: Les Mercenaires de l’espace 1993',
        'Dragon Ball Z: Los guerreros de plata 1993',
        'Dragon Ball Z: Freezer contraataca 1993',
        'Dragon Ball Z: Mercenari dello spazio 1993'
      ])
      // The second wave leaves out the sites that ask by IMDb id: they would only answer the same again.
      expect(h.searchOptions.slice(2).every((o) => o?.textSitesOnly === true)).toBe(true)
      expect(h.searchOptions.slice(0, 2).some((o) => o?.textSitesOnly)).toBe(false)
      expect(out).toMatchObject({ status: 'queued' })
      expect(h.enqueued[0]).toMatchObject({ release: { rawName: named } })
    })

    it('Auto does not ask it when the main names already found a copy it takes; the list always asks it, whatever the settings', async () => {
      h.results = () => [raw('Dragon.Ball.Z.Bojack.Unbound.1993.1080p.BluRay.x264', 40)]
      await h.grab.auto(movie)
      expect(h.searches.map((q) => q.text)).toEqual(['Dragon Ball Z: Bojack Unbound 1993'])
      await h.grab.list(movie)
      // The list's filters work on everything found, so what it asks never depends on the saved settings.
      expect(h.searches.slice(1).map((q) => q.text)).toEqual([
        'Dragon Ball Z: Bojack Unbound 1993',
        'Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu 1993',
        'Dragon Ball Z: Les Mercenaires de l’espace 1993',
        'Dragon Ball Z: Los guerreros de plata 1993',
        'Dragon Ball Z: Freezer contraataca 1993',
        'Dragon Ball Z: Mercenari dello spazio 1993'
      ])
    })

    it('the list asks it too when nothing would do, and shows what it found', async () => {
      h.results = (q) => (q.text.startsWith('Dragon Ball Z: Freezer') ? [raw('Dragon.Ball.Z.Freezer.contraataca.1993.1080p.x264', 2)] : [])
      const list = await h.grab.list(movie)
      expect(h.searches.filter((q) => q.text.includes('Freezer'))).toHaveLength(1)
      expect(list.rows.map((r) => r.rawName)).toEqual(['Dragon.Ball.Z.Freezer.contraataca.1993.1080p.x264'])
    })
  })

  it('leaves out copies of other films and TV episodes; a far year stays, for the score to weigh', async () => {
    dune()
    h.results = () => [
      raw('Dune.2021.1080p', 900),
      raw('Dune.Part.Two.2024.1080p', 100),
      raw('Dune.Part.Two.S01E01.1080p', 900),
      raw('Dune.Part.Two.2019.1080p', 900)
    ]
    await h.grab.auto(movie)
    expect(h.rankInputs[0]?.releases.map((r) => r.title)).toEqual(['Dune.Part.Two.2024.1080p', 'Dune.Part.Two.2019.1080p'])
    expect(h.rankInputs[0]?.years).toEqual({ main: 2024, known: [] })
  })

  it('never takes a copy of a namesake: Dune 2021 is not satisfied by Dune 1984', async () => {
    h.tmdb.movies.set(1, { title: 'Dune', year: '2021', runtimeMin: 155, releaseDate: '2021-09-15', notOut: false })
    h.tmdb.ids.set('movie:1', { imdbId: 'tt1160419', tvdbId: null, originalTitle: null, releaseYears: [2021, 2022] })
    h.tmdb.namesakes.set(1, [1984])
    h.results = () => [raw('Dune.1984.1080p.BluRay.x264', 900), raw('Dune.1985.1080p.x264', 900), raw('Dune.2021.1080p.WEB.x264', 20), raw('Dune.2022.1080p.x264', 10)]
    const out = await h.grab.auto(movie)
    expect(h.rankInputs[0]?.releases.map((r) => r.title)).toEqual(['Dune.2021.1080p.WEB.x264', 'Dune.2022.1080p.x264'])
    expect(h.rankInputs[0]?.years).toEqual({ main: 2021, known: [2022] })
    expect(out).toMatchObject({ status: 'queued' })
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: 'Dune.2021.1080p.WEB.x264' } })
  })

  it('asks a site that had nothing for "title year" once more for the title alone, and takes the copy named after the year it opened', async () => {
    // Plan 9 from Outer Space: TMDB's date is the 1957 premiere, it opened in 1959, its copies say 1959.
    h.tmdb.movies.set(1, { title: 'Plan 9 from Outer Space', year: '1957', runtimeMin: 79, releaseDate: '1957-03-15', notOut: false })
    h.tmdb.ids.set('movie:1', { imdbId: 'tt0052077', tvdbId: null, originalTitle: null, releaseYears: [1957, 1959] })
    h.sites = ['FakeSite', 'Other']
    h.results = (q, o) =>
      q.text === 'Plan 9 from Outer Space' && o?.site === 'FakeSite' ? [raw('Plan.9.from.Outer.Space.1959.1080p.BluRay.x264', 45)] : q.text.endsWith('1957') ? [raw('Plan.9.from.Outer.Space.1958.720p', 3, { site: 'Other' })] : []
    const out = await h.grab.auto(movie)
    // "Other" brought a copy: it is not asked again.
    expect(h.searches.map((q) => q.text)).toEqual(['Plan 9 from Outer Space 1957', 'Plan 9 from Outer Space'])
    expect(h.searchOptions[1]?.site).toBe('FakeSite')
    expect(h.rankInputs[0]?.years).toEqual({ main: 1957, known: [1959] })
    expect(out).toMatchObject({ status: 'queued' })
    expect(h.enqueued[0]).toMatchObject({ title: 'Plan 9 from Outer Space (1957)', release: { rawName: 'Plan.9.from.Outer.Space.1959.1080p.BluRay.x264' } })
  })

  it('does not ask again when every site brought something for "title year"', async () => {
    dune()
    h.sites = ['FakeSite']
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 100)]
    await h.grab.auto(movie)
    expect(h.searches.map((q) => q.text)).toEqual(['Dune: Part Two 2024'])
  })

  it('drops copies the downloader could not start, and rebuilds a magnet from an infohash', async () => {
    dune()
    h.results = () => [
      raw('Dune.Part.Two.2024.A', 90, { magnet: null, torrentUrl: null, infohash: null }),
      raw('Dune.Part.Two.2024.B', 80, { magnet: null, torrentUrl: null, infohash: 'ABCDEF' })
    ]
    await h.grab.auto(movie)
    expect(h.rankInputs[0]?.releases).toHaveLength(1)
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.B', magnet: 'magnet:?xt=urn:btih:ABCDEF' })
  })

  it('says "no good match" when rank finds nothing acceptable, and enqueues nothing', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 2)]
    expect(await h.grab.auto(movie)).toEqual({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] })
    expect(h.enqueued).toEqual([])
  })

  it('says "no good match" when nothing was found at all (rank never runs on an empty set)', async () => {
    dune()
    expect(await h.grab.auto(movie)).toEqual({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] })
    expect(h.rankInputs).toEqual([])
  })

  it('answers notOut without searching', async () => {
    dune({ notOut: true, releaseDate: '2099-01-01' })
    expect(await h.grab.auto(movie)).toEqual({ status: 'notOut', title: 'Dune: Part Two', releaseDate: '2099-01-01' })
    expect(h.searches).toEqual([])
  })

  it('asks "get it again?" when downloaded before; any choice then goes ahead', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 300)]
    addHistory(h.db, { kind: 'movie', tmdbId: 1 })
    expect(await h.grab.auto(movie)).toEqual({ status: 'needsChoice', title: 'Dune: Part Two', prompt: { kind: 'again' } })
    expect(h.searches).toEqual([])
    expect((await h.grab.auto(movie, 'again')).status).toBe('queued')
    expect((await h.grab.auto(movie, 'missing')).status).toBe('queued')
    expect(h.enqueued).toHaveLength(2)
  })

  it('answers alreadyQueued before asking anything else', async () => {
    dune()
    addHistory(h.db, { kind: 'movie', tmdbId: 1 })
    h.queued.add(JSON.stringify(movie))
    expect(await h.grab.auto(movie)).toEqual({ status: 'alreadyQueued', title: 'Dune: Part Two' })
    expect(h.searches).toEqual([])
  })

  it('passes the downloaded names to rank', async () => {
    dune()
    h.downloadedNames.add('Dune.Part.Two.2024.1080p')
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 300)]
    await h.grab.list(movie)
    expect(h.rankInputs[0]?.downloadedNames.has('Dune.Part.Two.2024.1080p')).toBe(true)
  })
})

const showT = 5
const ep = (s: number, e: number): GrabTarget => ({ kind: 'episode', tmdbId: showT, season: s, episode: e })
const seasonT = (s: number): GrabTarget => ({ kind: 'season', tmdbId: showT, season: s })
const showTarget: GrabTarget = { kind: 'show', tmdbId: showT }

function bear(seasons = [season(1, 8), season(2, 10), season(3, 10, 6)]): void {
  h.tmdb.shows.set(showT, { title: 'The Bear', year: '2022', runtimeMin: 40, seasons })
  h.tmdb.ids.set('show:5', { imdbId: 'tt14452776', tvdbId: null, originalTitle: null })
}

describe('episode', () => {
  it('fetches the episode and describes it for naming', async () => {
    const third = season(3, 10, 6)
    third.episodes[1]!.runtimeMin = 41
    third.episodes[9]!.runtimeMin = 90 // not aired
    bear([season(1, 8), season(2, 10), third])
    h.results = (q) => (q.text === 'The Bear S02E03' ? [raw('The.Bear.S02E03.1080p', 120), raw('The.Bear.S02E04.1080p', 500)] : [])
    const out = await h.grab.auto(ep(2, 3))
    expect(out).toEqual({ status: 'queued', title: 'The Bear — S02E03', downloadIds: [1] })
    expect(h.searches[0]).toEqual({ media: 'tv', text: 'The Bear S02E03', imdbId: 'tt14452776', tmdbId: 5, season: 2, episode: 3 })
    expect(h.rankInputs[0]?.runtimeMinutes).toBe(40)
    expect(h.rankInputs[0]?.seasonEpisodes).toEqual({ 1: 8, 2: 10, 3: 6 })
    expect(h.rankInputs[0]?.episodeMinutes).toEqual({ 1: {}, 2: {}, 3: { 2: 41 } })
    expect(h.enqueued[0]).toMatchObject({
      title: 'The Bear — S02E03',
      media: 'tv',
      target: ep(2, 3),
      items: [{ kind: 'episode', title: 'Episode 3', showTitle: 'The Bear', showYear: 2022, tmdbId: 5, season: 2, episode: 3 }]
    })
    // the season packs are always asked too: one of them could beat the episode's own copies
    expect(h.searches.map((s) => s.text)).toEqual(['The Bear S02E03', 'The Bear S02'])
  })

  it('takes a pack that scores better than the episode’s own copies, and only that episode from it', async () => {
    bear()
    h.results = (q) => (q.text === 'The Bear S02E03' ? [raw('The.Bear.S02E03.1080p', 20)] : [raw('The.Bear.S02.1080p', 400)])
    expect((await h.grab.auto(ep(2, 3))).status).toBe('queued')
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'The.Bear.S02.1080p' })
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([3])
  })

  it('falls back to season packs and takes just that episode from the pack', async () => {
    bear()
    h.results = (q) => (q.text === 'The Bear S02' ? [raw('The.Bear.S02.1080p.COMPLETE', 200)] : [])
    const out = await h.grab.auto(ep(2, 4))
    expect(out.status).toBe('queued')
    expect(h.searches.map((s) => s.text)).toEqual(['The Bear S02E04', 'The Bear S02'])
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'The.Bear.S02.1080p.COMPLETE' })
    expect(h.enqueued[0]?.items).toHaveLength(1)
    expect(h.enqueued[0]?.items[0]).toMatchObject({ season: 2, episode: 4 })
  })

  it('never offers another season’s pack', async () => {
    bear()
    h.results = () => [raw('The.Bear.S01.1080p', 200), raw('The.Bear.S02E09.1080p', 200)]
    expect((await h.grab.auto(ep(2, 4))).status).toBe('noMatch')
  })

  it('does not search for an episode that has not aired', async () => {
    bear()
    expect(await h.grab.auto(ep(3, 8))).toEqual({
      status: 'notOut',
      title: 'The Bear — S03E08',
      releaseDate: '2099-01-01'
    })
    expect(h.searches).toEqual([])
  })

  it('refuses an episode TMDB does not know', async () => {
    bear()
    await expect(h.grab.auto(ep(2, 99))).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await expect(h.grab.auto(ep(9, 1))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('asks "get it again?" for a downloaded episode', async () => {
    bear()
    addHistory(h.db, { kind: 'episode', tmdbId: 5, season: 2, episode: 3 })
    expect((await h.grab.auto(ep(2, 3))).status).toBe('needsChoice')
    expect(await h.grab.auto(ep(2, 3))).toMatchObject({ prompt: { kind: 'again' } })
  })
})

const s2pack = raw('The.Bear.S02.1080p.COMPLETE', 200)

describe('season', () => {
  it('takes a season pack for a finished season, one request with every episode', async () => {
    bear()
    h.results = () => [s2pack, raw('The.Bear.S02E01.1080p', 90)]
    const out = await h.grab.auto(seasonT(2))
    expect(out).toEqual({ status: 'queued', title: 'The Bear — Season 2', downloadIds: [1] })
    // the single episode was weighed against the pack for its episode
    expect(h.rankInputs[0]?.releases.map((r) => r.title)).toEqual(['The.Bear.S02.1080p.COMPLETE', 'The.Bear.S02E01.1080p'])
    const req = h.enqueued[0]!
    expect(req.title).toBe('The Bear — Season 2')
    expect(req.target).toEqual(seasonT(2))
    expect(req.items.map((i) => i.episode)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])
  })

  it('takes a much better copy of one episode beside the pack, and the pack brings only the others', async () => {
    bear()
    h.results = () => [s2pack, raw('The.Bear.S02E01.1080p', 900)]
    expect(await h.grab.auto(seasonT(2))).toMatchObject({ status: 'queued', downloadIds: [1, 2] })
    expect(h.enqueued.map((r) => ({ release: r.release, episodes: r.items.map((i) => i.episode) }))).toMatchObject([
      { release: { rawName: 'The.Bear.S02E01.1080p' }, episodes: [1] },
      { release: { rawName: 'The.Bear.S02.1080p.COMPLETE' }, episodes: [2, 3, 4, 5, 6, 7, 8, 9, 10] }
    ])
  })

  it('a pack scoring about as well as the episodes is taken in one go', async () => {
    bear([season(1, 3)])
    // every copy scores the same: one download beats three
    h.results = () => [1, 2, 3].map((e) => raw(`The.Bear.S01E0${e}.1080p`, 100)).concat(raw('The.Bear.S01.1080p', 100))
    expect(await h.grab.auto(seasonT(1))).toMatchObject({ status: 'queued', downloadIds: [1] })
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'The.Bear.S01.1080p' })
  })

  it('falls back to single episodes when no pack fits, each its own row', async () => {
    bear([season(1, 3)])
    h.results = (q) => {
      if (q.episode === undefined) return []
      return [raw(`The.Bear.S01E0${q.episode}.1080p`, 100 + q.episode)]
    }
    const out = await h.grab.auto(seasonT(1))
    expect(out).toMatchObject({ status: 'queued', downloadIds: [1, 2, 3] })
    expect(h.enqueued.map((r) => r.target)).toEqual([ep(1, 1), ep(1, 2), ep(1, 3)])
    expect(h.enqueued.map((r) => r.title)).toEqual(['The Bear — S01E01', 'The Bear — S01E02', 'The Bear — S01E03'])
  })

  it('grabs the aired episodes one by one while the season is still airing, skipping unaired ones', async () => {
    bear()
    // a pack exists but a season that is still airing is never taken as a pack
    h.results = (q) => (q.episode === undefined ? [s2pack, raw('The.Bear.S03E01.1080p', 90)] : [raw(`The.Bear.S03E0${q.episode}.720p`, 90)])
    const out = await h.grab.auto(seasonT(3))
    expect(out.status).toBe('queued')
    expect(h.enqueued.map((r) => r.target)).toEqual([1, 2, 3, 4, 5, 6].map((e) => ep(3, e)))
  })

  it('uses one request when several episodes come from the same pack', async () => {
    bear([season(3, 4, 3)])
    const pack = raw('The.Bear.S03.1080p.COMPLETE', 150)
    h.results = (q) => (q.episode === undefined ? [pack] : [])
    // airing: pack is in the pool, covers every aired episode, ranks best for each of them
    const out = await h.grab.auto(seasonT(3))
    expect(out).toMatchObject({ status: 'queued', downloadIds: [1] })
    expect(h.enqueued[0]?.target).toEqual(seasonT(3))
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([1, 2, 3])
  })

  it('reports no good match when neither a pack nor any episode fits', async () => {
    bear([season(1, 2)])
    h.results = () => [raw('The.Bear.S01.1080p', 1)]
    expect((await h.grab.auto(seasonT(1))).status).toBe('noMatch')
    expect(h.enqueued).toEqual([])
  })

  it('asks "Only the missing N / All N again" for a partly downloaded season, counting aired episodes only', async () => {
    bear()
    for (const e of [1, 2]) addHistory(h.db, { kind: 'episode', tmdbId: 5, season: 3, episode: e })
    addHistory(h.db, { kind: 'episode', tmdbId: 5, season: 3, episode: 9 }) // not aired: ignored
    expect(await h.grab.auto(seasonT(3))).toEqual({
      status: 'needsChoice',
      title: 'The Bear — Season 3',
      prompt: { kind: 'partly', have: 2, total: 6, unit: 'episodes' }
    })
    expect(h.searches).toEqual([])
  })

  it('"missing" fetches only the episodes not downloaded; "all" fetches every aired one', async () => {
    bear([season(2, 10)])
    for (const e of [1, 2, 3, 4, 5, 6]) addHistory(h.db, { kind: 'episode', tmdbId: 5, season: 2, episode: e })
    h.results = () => [s2pack]
    await h.grab.auto(seasonT(2), 'missing')
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([7, 8, 9, 10])
    await h.grab.auto(seasonT(2), 'all')
    expect(h.enqueued[1]?.items).toHaveLength(10)
    await h.grab.auto(seasonT(2), 'again')
    expect(h.enqueued[2]?.items).toHaveLength(10)
  })

  it('a fully downloaded season gets the plain "again" question', async () => {
    bear([season(2, 3)])
    for (const e of [1, 2, 3]) addHistory(h.db, { kind: 'episode', tmdbId: 5, season: 2, episode: e })
    expect(await h.grab.auto(seasonT(2))).toMatchObject({ prompt: { kind: 'again' } })
  })

  it('"missing" on a complete season has nothing to skip and fetches everything', async () => {
    bear([season(2, 3)])
    for (const e of [1, 2, 3]) addHistory(h.db, { kind: 'episode', tmdbId: 5, season: 2, episode: e })
    h.results = () => [raw('The.Bear.S02.1080p', 100)]
    await h.grab.auto(seasonT(2), 'missing')
    expect(h.enqueued[0]?.items).toHaveLength(3)
  })

  it('a season with nothing aired is notOut with its first air date', async () => {
    bear([season(1, 2, 0)])
    expect(await h.grab.auto(seasonT(1))).toEqual({ status: 'notOut', title: 'The Bear — Season 1', releaseDate: '2099-01-01' })
  })

  it('refuses an unknown season', async () => {
    bear()
    await expect(h.grab.auto(seasonT(7))).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('show', () => {
  it('goes season by season, one row per season, skipping seasons with nothing to fetch', async () => {
    bear([season(1, 2), season(2, 2)])
    h.results = (q) => (q.season === 1 ? [raw('The.Bear.S01.1080p', 100)] : [raw('The.Bear.S02.1080p', 100)])
    const out = await h.grab.auto(showTarget)
    expect(out).toEqual({ status: 'queued', title: 'The Bear', downloadIds: [1, 2] })
    expect(h.enqueued.map((r) => r.target)).toEqual([seasonT(1), seasonT(2)])
  })

  it('asks with the counts of the whole show, then only fetches what is missing', async () => {
    bear([season(1, 2), season(2, 3)])
    for (const [s, e] of [[1, 1], [1, 2], [2, 1]] as const) addHistory(h.db, { kind: 'episode', tmdbId: 5, season: s, episode: e })
    expect(await h.grab.auto(showTarget)).toMatchObject({
      status: 'needsChoice',
      prompt: { kind: 'partly', have: 3, total: 5, unit: 'episodes' }
    })
    h.results = () => [raw('The.Bear.S02.1080p', 100)]
    const out = await h.grab.auto(showTarget, 'missing')
    expect(out).toMatchObject({ status: 'queued', downloadIds: [1] }) // season 1 is complete: nothing asked for it
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([2, 3])
    expect(h.searches.filter((s) => s.season !== undefined).every((s) => s.season === 2)).toBe(true)
  })

  it('says no good match when no season could be fetched', async () => {
    bear([season(1, 2)])
    expect((await h.grab.auto(showTarget)).status).toBe('noMatch')
  })

  it('lists every pack of the show for Interactive, one list ranked together; a whole-show pack brings every aired episode', async () => {
    bear([season(1, 2), season(2, 2, 1)])
    h.results = () => [raw('The.Bear.Complete.1080p', 200), raw('The.Bear.S01.1080p', 500)]
    const list = await h.grab.list(showTarget)
    expect(list.rows.map((r) => [r.rawName, r.fit?.exact])).toEqual([
      ['The.Bear.S01.1080p', false],
      ['The.Bear.Complete.1080p', true]
    ])
    expect(list.rows.find((r) => r.id === list.bestId)?.rawName).toBe('The.Bear.S01.1080p')
    // a pack of one season brings only that season
    expect((await h.grab.pick(showTarget, list.bestId!)).status).toBe('queued')
    expect(h.enqueued[0]?.items.map((i) => [i.season, i.episode])).toEqual([[1, 1], [1, 2]])
    await h.grab.pick(showTarget, list.rows[1]!.id)
    expect(h.enqueued[1]?.items.map((i) => [i.season, i.episode])).toEqual([[1, 1], [1, 2], [2, 1]])
  })
})

const songT: GrabTarget = { kind: 'song', recordingId: 'rec-1', albumId: 'alb-1' }
const albumT: GrabTarget = { kind: 'album', albumId: 'alb-1' }

function meteora(): void {
  h.music.albums.set('alb-1', albumView('alb-1', 'Meteora', [track(1, 'Foreword'), track(2, 'Don’t Stay'), track(3, 'Somewhere I Belong')]))
  h.music.songs.set('rec-1', songView('rec-1', 'Foreword', 187_000))
  for (const [t, id] of [['Foreword', 'v1'], ['Don’t Stay', 'v2'], ['Somewhere I Belong', 'v3']] as const) {
    h.yt.videos.set(t, { videoId: id, durationSeconds: 180 })
  }
}

describe('the backup sites', () => {
  const good = (n: number) => Array.from({ length: n }, (_, i) => raw(`Dune.Part.Two.2024.1080p.WEB-DL-G${i}`, 300 - i))

  it('are asked for a film only when fewer than three usable copies were found, and their copies count', async () => {
    dune()
    h.results = () => good(3)
    await h.grab.auto(movie)
    expect(h.backupSearches).toEqual([])
    h.results = () => []
    h.backupResults = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL-LATE', 30)]
    expect(await h.grab.auto(movie)).toMatchObject({ status: 'queued' })
    expect(h.backupSearches.length).toBeGreaterThan(0)
    expect(h.enqueued.at(-1)?.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.WEB-DL-LATE' })
  })

  it('bring only the episodes of a season nobody else had', async () => {
    bear([season(1, 3)])
    h.results = (q) => (q.episode === undefined || q.episode === 2 ? [] : [raw(`The.Bear.S01E0${q.episode}.1080p`, 100)])
    h.backupResults = (q) => (q.episode === 2 ? [raw('The.Bear.S01E02.1080p', 20)] : [])
    expect(await h.grab.auto(seasonT(1))).toMatchObject({ status: 'queued', downloadIds: [1, 2, 3] })
    expect(new Set(h.backupSearches.map((q) => q.episode))).toEqual(new Set([undefined, 2]))
  })

  it('are left alone when the season is complete', async () => {
    bear()
    h.results = () => [s2pack]
    await h.grab.auto(seasonT(2))
    expect(h.backupSearches).toEqual([])
  })

  it('are not asked for each episode of a season nobody has', async () => {
    bear()
    await h.grab.auto(seasonT(2))
    expect(h.backupSearches.length).toBeGreaterThan(0)
    expect(h.backupSearches.every((q) => q.episode === undefined)).toBe(true)
  })

  it('bring the one song of an album the others lack', async () => {
    meteora()
    h.yt.videos.clear()
    const song = (text: string) => [raw(`${text.replace('Linkin Park ', 'Linkin Park - ')} [MP3 320]`, 30)]
    const singles = ['Linkin Park Foreword', 'Linkin Park Somewhere I Belong']
    h.results = (q) => (singles.includes(q.text) ? song(q.text) : [])
    h.backupResults = (q) => (q.text === 'Linkin Park Don’t Stay' ? [raw('Linkin Park - Dont Stay [MP3 320]', 30)] : [])
    expect(await h.grab.auto(albumT)).toMatchObject({ status: 'queued' })
    expect(h.enqueued.map((r) => (r.release as { rawName: string }).rawName)).toContain('Linkin Park - Dont Stay [MP3 320]')
  })
})

describe('song', () => {
  it('takes the YouTube Music copy first and never searches the indexers when the user put YouTube Music first', async () => {
    meteora()
    h.settings.quality.music.first = 'youtube'
    const out = await h.grab.auto(songT)
    expect(out).toEqual({ status: 'queued', title: 'Foreword', downloadIds: [1] })
    expect(h.searches).toEqual([])
    expect(h.yt.asked).toEqual(['Foreword'])
    expect(h.enqueued[0]).toMatchObject({
      title: 'Linkin Park — Foreword',
      media: 'music',
      target: songT,
      method: 'ytmusic',
      release: { source: 'youtubeMusic', videoId: 'v1', title: 'Foreword (audio)', durationSeconds: 180 },
      items: [{ kind: 'song', title: 'Foreword', recordingId: 'rec-1', albumId: 'alb-1', artist: 'Linkin Park', album: 'Meteora', year: 2003, trackNumber: 1 }]
    })
    expect(h.enqueued[0]?.release).not.toHaveProperty('tracks')
  })

  it('falls back to torrents when YouTube Music has no match, using the debrid/torrent method', async () => {
    meteora()
    h.yt.videos.clear()
    h.settings.downloadMethod = 'torrent'
    h.results = (q) => (q.album ? [raw('Linkin Park - Meteora (2003) [MP3 320]', 80), raw('Somebody Else - Meteora [MP3 320]', 500)] : [])
    const out = await h.grab.auto(songT)
    expect(out.status).toBe('queued')
    expect(h.searches[0]).toMatchObject({ media: 'music', artist: 'Linkin Park', album: 'Meteora' })
    expect(h.rankInputs[0]?.releases.map((r) => r.title)).toEqual(['Linkin Park - Meteora (2003) [MP3 320]'])
    expect(h.rankInputs[0]?.runtimeMinutes).toBeNull()
    expect(h.enqueued[0]).toMatchObject({ method: 'torrent', release: { source: 'torrent' }, items: [{ recordingId: 'rec-1' }] })
  })

  it('treats a failing matcher as no match and still tries torrents', async () => {
    meteora()
    h.yt.throws = true
    h.results = () => [raw('Linkin Park - Foreword (single) MP3', 30)]
    expect((await h.grab.auto(songT)).status).toBe('queued')
    expect(h.enqueued[0]?.method).toBe('torrent')
  })

  it('asks the song’s own name when the album search found nothing', async () => {
    meteora()
    h.yt.videos.clear()
    h.results = (q) => (q.album ? [] : [raw('Linkin Park - Foreword [FLAC]', 30)])
    expect((await h.grab.auto(songT)).status).toBe('queued')
    expect(h.searches.map((s) => s.text)).toEqual(['Linkin Park Meteora', 'Linkin Park Foreword'])
  })

  it('looks for a song with guests under its main artist, and keeps the full credit on the download', async () => {
    meteora()
    h.yt.videos.clear()
    h.music.songs.set('rec-1', { ...songView('rec-1', 'Foreword', 187_000), artist: 'Linkin Park with Jay-Z', mainArtist: 'Linkin Park' })
    h.results = (q) => (q.album ? [] : [raw('Linkin Park - Foreword [FLAC]', 30)])
    expect((await h.grab.auto(songT)).status).toBe('queued')
    expect(h.searches.map((s) => s.text)).toEqual(['Linkin Park Meteora', 'Linkin Park Foreword'])
    expect(h.enqueued[0]).toMatchObject({ title: 'Linkin Park with Jay-Z — Foreword', items: [{ artist: 'Linkin Park with Jay-Z' }] })
  })

  it('a song found on YouTube Music by its names is queued from that video, with no lookup and no torrent search', async () => {
    const lost: GrabTarget = { kind: 'ytmSong', videoId: 'vid-lost', title: 'Lost Demo', artist: 'Linkin Park', album: null, durationSeconds: 201 }
    const out = await h.grab.auto(lost)
    expect(out).toEqual({ status: 'queued', title: 'Lost Demo', downloadIds: [1] })
    expect(h.yt.asked).toEqual([])
    expect(h.searches).toEqual([])
    expect(h.enqueued[0]).toMatchObject({
      title: 'Linkin Park — Lost Demo',
      target: lost,
      method: 'ytmusic',
      release: { source: 'youtubeMusic', videoId: 'vid-lost', durationSeconds: 201 },
      items: [{ kind: 'song', title: 'Lost Demo', recordingId: 'vid-lost', albumId: 'ytm:vid-lost', artist: 'Linkin Park', album: 'Lost Demo' }]
    })
  })

  it('says no good match when neither way works', async () => {
    meteora()
    h.yt.videos.clear()
    expect(await h.grab.auto(songT)).toEqual({ status: 'noMatch', title: 'Foreword', waiting: [] })
  })

  it('follows the user’s order: torrents first when ranked first, YouTube Music after', async () => {
    meteora()
    h.settings.quality.music.mode = 'custom'
    h.settings.quality.music.rank = ['mp3_320', 'youtubeMusic']
    h.results = () => [raw('Linkin Park - Meteora MP3 320', 50)]
    await h.grab.auto(songT)
    expect(h.enqueued[0]?.release.source).toBe('torrent')
    expect(h.yt.asked).toEqual([])
    h.results = () => []
    await h.grab.auto(songT)
    expect(h.enqueued[1]?.release.source).toBe('youtubeMusic')
  })

  // Reported 2026-12-17: torrents first by default, YouTube Music only when no torrent is found; a setting flips the two.
  it('Use defaults: torrents first, YouTube Music only when no torrent is found', async () => {
    meteora()
    h.results = () => [raw('Linkin Park - Meteora MP3 320', 50)]
    await h.grab.auto(songT)
    expect(h.enqueued[0]?.release.source).toBe('torrent')
    expect(h.yt.asked).toEqual([])
    h.results = () => []
    await h.grab.auto(songT)
    expect(h.enqueued[1]?.release.source).toBe('youtubeMusic')
  })

  it('Use defaults ignores a stored custom order and follows the "try first" choice', async () => {
    meteora()
    h.settings.quality.music.mode = 'default'
    h.settings.quality.music.first = 'youtube'
    h.settings.quality.music.rank = ['mp3_320']
    h.results = () => [raw('Linkin Park - Meteora MP3 320', 50)]
    await h.grab.auto(songT)
    expect(h.enqueued[0]?.release.source).toBe('youtubeMusic')
    h.settings.quality.music.first = 'torrent'
    h.settings.quality.music.rank = ['youtubeMusic']
    await h.grab.auto(songT)
    expect(h.enqueued[1]?.release.source).toBe('torrent')
  })

  it('finds a song in the artist’s discography when no album or single copy exists', async () => {
    meteora()
    h.yt.videos.clear()
    h.results = (q) => (q.text.includes('discography') ? [raw('Linkin Park - Discography 2000-2017 [MP3 320]', 40), raw('Various Artists - Discography MP3 320', 90)] : [])
    expect((await h.grab.auto(songT)).status).toBe('queued')
    expect(h.searches.map((s) => s.text)).toEqual(['Linkin Park Meteora', 'Linkin Park Foreword', 'Linkin Park discography'])
    expect(h.enqueued[0]).toMatchObject({ target: songT, release: { source: 'torrent', rawName: 'Linkin Park - Discography 2000-2017 [MP3 320]' }, items: [{ recordingId: 'rec-1', album: 'Meteora' }] })
  })

  it('does not use YouTube Music when the user left it out of the ranking', async () => {
    meteora()
    h.settings.quality.music.mode = 'custom'
    h.settings.quality.music.rank = ['mp3_320']
    expect((await h.grab.auto(songT)).status).toBe('noMatch')
    expect(h.yt.asked).toEqual([])
  })

  it('asks "get it again?" only for the album the song was downloaded from', async () => {
    meteora()
    addHistory(h.db, { kind: 'song', recordingId: 'rec-1', albumId: 'other-album' })
    expect((await h.grab.auto(songT)).status).toBe('queued')
    addHistory(h.db, { kind: 'song', recordingId: 'rec-1', albumId: 'alb-1' })
    expect(await h.grab.auto(songT)).toMatchObject({ status: 'needsChoice', prompt: { kind: 'again' } })
  })

  it('lists the YouTube Music row and torrent rows, best first, with exactly one best', async () => {
    meteora()
    h.settings.quality.music.first = 'youtube'
    h.results = () => [raw('Linkin Park - Meteora MP3 320', 50), raw('Linkin Park - Meteora FLAC', 70)]
    const list = await h.grab.list(songT)
    expect(list.title).toBe('Foreword')
    expect(list.rows.map((r) => r.source)).toEqual(['youtubeMusic', 'torrent', 'torrent'])
    expect(list.rows.filter((r) => r.best)).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ best: true, trust: null, site: 'YouTube Music', media: 'music' })
    expect(list.bestId).toBe(list.rows[0]?.id)
  })

  it('lists torrent rows alone when YouTube Music has no match; best is the torrent best', async () => {
    meteora()
    h.yt.videos.clear()
    h.results = () => [raw('Linkin Park - Meteora MP3 320', 50), raw('Linkin Park - Meteora FLAC', 3)]
    const list = await h.grab.list(songT)
    expect(list.rows.map((r) => r.source)).toEqual(['torrent', 'torrent'])
    expect(list.rows[0]?.best).toBe(true)
    expect(list.rows[1]?.best).toBe(false)
  })
})

describe('album', () => {
  it('matches every track on YouTube Music and queues one row carrying them all', async () => {
    meteora()
    const out = await h.grab.auto(albumT)
    expect(out).toEqual({ status: 'queued', title: 'Meteora', downloadIds: [1] })
    expect(h.yt.asked).toEqual(['Foreword', 'Don’t Stay', 'Somewhere I Belong'])
    const req = h.enqueued[0]!
    expect(req).toMatchObject({ title: 'Linkin Park — Meteora', media: 'music', method: 'ytmusic', target: albumT })
    expect(req.release).toMatchObject({ source: 'youtubeMusic', videoId: 'v1', title: 'Meteora', durationSeconds: 540 })
    expect((req.release as { tracks: unknown[] }).tracks).toEqual([
      { recordingId: 'rec-1', videoId: 'v1', title: 'Foreword (audio)', durationSeconds: 180 },
      { recordingId: 'rec-2', videoId: 'v2', title: 'Don’t Stay (audio)', durationSeconds: 180 },
      { recordingId: 'rec-3', videoId: 'v3', title: 'Somewhere I Belong (audio)', durationSeconds: 180 }
    ])
    expect(req.items.map((i) => [i.recordingId, i.trackNumber])).toEqual([['rec-1', 1], ['rec-2', 2], ['rec-3', 3]])
  })

  it('one unmatched track means no YouTube Music copy: torrents take over (and the matcher stops at the miss)', async () => {
    meteora()
    h.settings.quality.music.first = 'youtube'
    h.yt.videos.delete('Don’t Stay')
    h.results = () => [raw('Linkin Park - Meteora (2003) MP3 320', 60)]
    expect((await h.grab.auto(albumT)).status).toBe('queued')
    expect(h.yt.asked).toEqual(['Foreword', 'Don’t Stay'])
    expect(h.enqueued[0]).toMatchObject({ method: 'torrent', release: { source: 'torrent' } })
    expect(h.enqueued[0]?.items).toHaveLength(3)
  })

  // Reported 2026-12-17: an album nobody shares whole is put together from copies of its single songs.
  it('gathers an album from single-song copies when no album or discography copy exists', async () => {
    meteora()
    h.yt.videos.clear()
    h.results = (q) =>
      q.text === 'Linkin Park Foreword'
        ? [raw('Linkin Park - Foreword (single) [MP3 320]', 30), raw('Linkin Park - Foreword MP3 320kbps', 10)]
        : q.text === 'Linkin Park Don’t Stay'
          ? [raw('Linkin Park - Dont Stay [MP3 320]', 30)]
          : q.text === 'Linkin Park Somewhere I Belong'
            ? [raw('Linkin Park - Somewhere I Belong [MP3 320]', 30)]
            : []
    expect((await h.grab.auto(albumT)).status).toBe('queued')
    expect(h.enqueued.map((r) => [r.title, r.target.kind, r.items.map((i) => i.recordingId)])).toEqual([
      ['Linkin Park — Foreword', 'song', ['rec-1']],
      ['Linkin Park — Don’t Stay', 'song', ['rec-2']],
      ['Linkin Park — Somewhere I Belong', 'song', ['rec-3']]
    ])
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'Linkin Park - Foreword (single) [MP3 320]' })
    expect(h.enqueued[0]?.fallbacks?.map((f) => f.source === 'torrent' && f.rawName)).toEqual(['Linkin Park - Foreword MP3 320kbps'])
  })

  it('a song no copy holds: YouTube Music brings the whole album instead, and only when it has nothing either are the found songs queued', async () => {
    meteora()
    h.results = (q) => (q.text === 'Linkin Park Foreword' ? [raw('Linkin Park - Foreword (single) [MP3 320]', 30)] : [])
    await h.grab.auto(albumT)
    expect(h.enqueued[0]).toMatchObject({ method: 'ytmusic', target: albumT })
    h.yt.videos.clear()
    await h.grab.auto(albumT, 'all')
    expect(h.enqueued.slice(1).map((r) => r.items.map((i) => i.recordingId))).toEqual([['rec-1']])
  })

  it('lists the single-song copies of an album no whole copy brings, none of them marked best', async () => {
    meteora()
    h.yt.videos.clear()
    h.results = (q) => (q.text === 'Linkin Park Foreword' ? [raw('Linkin Park - Foreword (single) [MP3 320]', 30)] : [])
    const list = await h.grab.list(albumT)
    expect(list.rows.map((r) => r.rawName)).toEqual(['Linkin Park - Foreword (single) [MP3 320]'])
    expect(list.bestId).toBeNull()
  })

  it('no YouTube Music copy and no torrent: no good match', async () => {
    meteora()
    h.yt.videos.clear()
    expect((await h.grab.auto(albumT)).status).toBe('noMatch')
  })

  it('asks for a partly downloaded album, then fetches only the missing songs on "missing"', async () => {
    meteora()
    addHistory(h.db, { kind: 'song', recordingId: 'rec-1', albumId: 'alb-1' })
    addHistory(h.db, { kind: 'song', recordingId: 'rec-9', albumId: 'other' }) // other album: not counted
    expect(await h.grab.auto(albumT)).toMatchObject({ status: 'needsChoice', prompt: { kind: 'partly', have: 1, total: 3, unit: 'songs' } })
    await h.grab.auto(albumT, 'missing')
    expect(h.yt.asked).toEqual(['Don’t Stay', 'Somewhere I Belong'])
    expect(h.enqueued[0]?.items.map((i) => i.recordingId)).toEqual(['rec-2', 'rec-3'])
    await h.grab.auto(albumT, 'all')
    expect(h.enqueued[1]?.items).toHaveLength(3)
  })

  it('a fully downloaded album gets the plain "again" question; the YouTube row shows the Downloaded mark in lists', async () => {
    meteora()
    for (const r of ['rec-1', 'rec-2', 'rec-3']) addHistory(h.db, { kind: 'song', recordingId: r, albumId: 'alb-1' })
    expect(await h.grab.auto(albumT)).toMatchObject({ prompt: { kind: 'again' } })
    const list = await h.grab.list(albumT)
    expect(list.rows[0]).toMatchObject({ source: 'youtubeMusic', downloaded: true })
  })

  it('refuses an album without songs', async () => {
    h.music.albums.set('alb-1', albumView('alb-1', 'Empty', []))
    await expect(h.grab.auto(albumT)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

// Reported 2026-10-27: "any issue on youtube should fallback to torrents, not fail". The queue asks this when a YouTube Music row fails.
describe('the fallback a failed YouTube Music row asks for', () => {
  const missing = { title: 'Linkin Park — Meteora', target: albumT, recordingIds: ['rec-2', 'rec-3'] }

  it('finds a torrent for the songs still missing, on the debrid/torrent method, with next copies, without asking YouTube again', async () => {
    meteora()
    h.results = () => [raw('Linkin Park - Meteora (2003) [MP3 320]', 80), raw('Linkin Park - Meteora 2003 MP3 320kbps', 40)]
    const answer = await h.grab.musicFallback(missing)
    expect(answer).toMatchObject({ found: true, method: 'torrent', release: { source: 'torrent', rawName: 'Linkin Park - Meteora (2003) [MP3 320]' } })
    expect(answer.found && answer.fallbacks.map((f) => f.source === 'torrent' && f.rawName)).toEqual(['Linkin Park - Meteora 2003 MP3 320kbps'])
    expect(h.yt.asked).toEqual([])
    expect(h.enqueued).toEqual([])
  })

  it('looks for torrents even when the setup ranks YouTube Music first and alone', async () => {
    meteora()
    h.settings.quality.music = { mode: 'custom', allowLossless: false, first: 'torrent', rank: ['youtubeMusic'] }
    h.results = () => [raw('Linkin Park - Meteora (2003) [MP3 320]', 80)]
    expect(await h.grab.musicFallback(missing)).toMatchObject({ found: true })
  })

  it('says there is no copy when no site has one', async () => {
    meteora()
    expect(await h.grab.musicFallback(missing)).toEqual({ found: false, reason: 'noCopy' })
  })

  it('never picks a direct torrent with no VPN on', async () => {
    meteora()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    h.results = () => [raw('Linkin Park - Meteora (2003) [MP3 320]', 80)]
    expect(await h.grab.musicFallback(missing)).toEqual({ found: false, reason: 'needsVpn' })
  })

  it('finds a lone song’s torrent too', async () => {
    meteora()
    h.results = (q) => (q.album ? [raw('Linkin Park - Meteora (2003) [MP3 320]', 80)] : [])
    expect(await h.grab.musicFallback({ title: 'Linkin Park — Foreword', target: songT, recordingIds: ['rec-1'] })).toMatchObject({ found: true, release: { source: 'torrent' } })
  })
})

describe('list and pick', () => {
  beforeEach(() => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 300), raw('Dune.Part.Two.2024.720p', 100), raw('Dune.Part.Two.2024.CAM', 1)]
  })

  it('lists every relevant copy, best first and flagged once, with fresh ids', async () => {
    const list = await h.grab.list(movie)
    expect(list).toMatchObject({ target: movie, title: 'Dune: Part Two' })
    expect(list.rows).toHaveLength(3)
    expect(list.rows.map((r) => r.best)).toEqual([true, false, false])
    expect(list.bestId).toBe(list.rows[0]?.id)
    expect(new Set(list.rows.map((r) => r.id)).size).toBe(3)
    expect(list.rows.some((r) => /^r\d$/.test(r.id))).toBe(false)
  })

  it('has no best id when nothing is acceptable, but still lists the risky rows', async () => {
    h.results = () => [raw('Dune.Part.Two.2024.CAM', 1)]
    const list = await h.grab.list(movie)
    expect(list.bestId).toBeNull()
    expect(list.rows).toHaveLength(1)
  })

  it('picking a row queues exactly that row', async () => {
    const list = await h.grab.list(movie)
    const out = await h.grab.pick(movie, list.rows[1]!.id)
    expect(out).toEqual({ status: 'queued', title: 'Dune: Part Two', downloadIds: [1] })
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.720p' })
  })

  it('a picked row is queued as hand-picked, with the usable copies Auto would take next', async () => {
    const list = await h.grab.list(movie)
    await h.grab.pick(movie, list.rows[1]!.id)
    expect(h.enqueued[0]?.handPicked).toBe(true)
    expect(h.enqueued[0]?.fallbacks?.map((f) => f.source === 'torrent' && f.rawName)).toEqual(['Dune.Part.Two.2024.1080p'])
  })

  it('picking works for a risky row too', async () => {
    const list = await h.grab.list(movie)
    await h.grab.pick(movie, list.rows[2]!.id)
    expect(h.enqueued[0]?.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.CAM' })
  })

  it('an unknown id is NOT_FOUND and queues nothing', async () => {
    await h.grab.list(movie)
    await expect(h.grab.pick(movie, 'nope')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect(h.enqueued).toEqual([])
  })

  it('a pick with no list at all is NOT_FOUND', async () => {
    await expect(h.grab.pick(movie, 'id1')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('an id from one target’s list does not work for another target', async () => {
    const list = await h.grab.list(movie)
    h.tmdb.movies.set(2, { title: 'Other', year: '2020', runtimeMin: 100, releaseDate: '2020-01-01', notOut: false })
    await h.grab.list({ kind: 'movie', tmdbId: 2 })
    await expect(h.grab.pick({ kind: 'movie', tmdbId: 2 }, list.rows[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('a row stays valid for 30 minutes and is gone after', async () => {
    const list = await h.grab.list(movie)
    h.clock.now += 30 * 60 * 1000
    expect((await h.grab.pick(movie, list.rows[0]!.id)).status).toBe('queued')
    h.clock.now += 1
    await expect(h.grab.pick(movie, list.rows[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('listing again replaces the earlier list for that target', async () => {
    const first = await h.grab.list(movie)
    const second = await h.grab.list(movie)
    await expect(h.grab.pick(movie, first.rows[0]!.id)).rejects.toMatchObject({ code: 'NOT_FOUND' })
    expect((await h.grab.pick(movie, second.rows[0]!.id)).status).toBe('queued')
  })

  it('picking something already waiting or downloading does not queue it twice', async () => {
    const list = await h.grab.list(movie)
    h.queued.add(JSON.stringify(movie))
    expect(await h.grab.pick(movie, list.rows[0]!.id)).toEqual({ status: 'alreadyQueued', title: 'Dune: Part Two' })
    expect(h.enqueued).toEqual([])
  })

  it('picking an episode list row from a pack takes only that episode', async () => {
    bear()
    h.results = (q) => (q.episode === undefined ? [s2pack] : [raw('The.Bear.S02E03.1080p', 90)])
    const list = await h.grab.list(ep(2, 3))
    expect(list.rows.map((r) => r.rawName).sort()).toEqual(['The.Bear.S02.1080p.COMPLETE', 'The.Bear.S02E03.1080p'])
    const pack = list.rows.find((r) => r.rawName.includes('COMPLETE'))!
    await h.grab.pick(ep(2, 3), pack.id)
    expect(h.enqueued[0]?.items).toHaveLength(1)
    expect(h.enqueued[0]?.target).toEqual(ep(2, 3))
  })

  it('an episode list mixes its own copies and the packs: Best match among everything, a pack says what the episode weighs', async () => {
    bear()
    h.results = (q) => (q.episode === undefined ? [s2pack] : [raw('The.Bear.S02E03.1080p', 90)])
    const list = await h.grab.list(ep(2, 3))
    const byName = new Map(list.rows.map((r) => [r.rawName, r]))
    expect(byName.get('The.Bear.S02E03.1080p')?.fit).toEqual({ exact: true, holds: 'episode', seasons: [2], episodes: [3], episodeBytes: null })
    // 2 GB over the 10 episodes of season 2
    expect(byName.get('The.Bear.S02.1080p.COMPLETE')?.fit).toEqual({ exact: false, holds: 'seasonPack', seasons: [2], episodes: [], episodeBytes: 200_000_000 })
    expect(list.rows.find((r) => r.id === list.bestId)?.rawName).toBe('The.Bear.S02.1080p.COMPLETE')
    expect(list.rows.filter((r) => r.best).map((r) => r.id)).toEqual([list.bestId])
  })

  it('a season list holds its single episodes too, and picking one queues just that episode', async () => {
    bear()
    h.results = () => [s2pack, raw('The.Bear.S02E05.1080p', 900), raw('The.Bear.S03E05.1080p', 900)]
    const list = await h.grab.list(seasonT(2))
    expect(list.rows.map((r) => [r.rawName, r.fit?.exact])).toEqual([
      ['The.Bear.S02E05.1080p', false],
      ['The.Bear.S02.1080p.COMPLETE', true]
    ])
    await h.grab.pick(seasonT(2), list.rows[0]!.id)
    expect(h.enqueued[0]?.target).toEqual(ep(2, 5))
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([5])
  })

  it('picking a season-list row queues every aired episode of the season', async () => {
    bear()
    h.results = () => [s2pack]
    const list = await h.grab.list(seasonT(2))
    await h.grab.pick(seasonT(2), list.rows[0]!.id)
    expect(h.enqueued[0]?.items).toHaveLength(10)
  })

  it('pick works for album and song lists (YouTube Music rows)', async () => {
    meteora()
    const list = await h.grab.list(albumT)
    const out = await h.grab.pick(albumT, list.rows[0]!.id)
    expect(out).toEqual({ status: 'queued', title: 'Meteora', downloadIds: [1] })
    expect(h.enqueued[0]?.method).toBe('ytmusic')
    const songList = await h.grab.list(songT)
    await h.grab.pick(songT, songList.rows[0]!.id)
    expect(h.enqueued[1]?.items[0]).toMatchObject({ recordingId: 'rec-1' })
  })
})

describe('sites that wait for their "I am human" check', () => {
  const site = (name: string, title: string, seeders: number) => raw(title, seeders, { site: name, definitionId: name.toLowerCase() })
  const lime = site('LimeTorrents', 'Dune.Part.Two.2024.720p.WEB-DL', 40)
  const x = site('1337x', 'Dune.Part.Two.2024.2160p.WEB-DL', 500)

  /** The first search leaves 1337x out waiting; asking 1337x alone (a join) answers with its copy. */
  function waitingSite(): void {
    dune()
    h.sites = ['LimeTorrents', '1337x']
    h.results = (_q, options) => {
      if (options?.site === '1337x') return [x]
      options?.onWaiting?.('1337x')
      return [lime]
    }
  }

  it('Interactive names the sites that were left out waiting', async () => {
    waitingSite()
    const list = await h.grab.list(movie)
    expect(list.waiting).toEqual(['1337x'])
    expect(list.rows.map((r) => r.rawName)).toEqual(['Dune.Part.Two.2024.720p.WEB-DL'])
  })

  it('a join asks only that site and merges its copies into the list, re-ranked: the best match may change', async () => {
    waitingSite()
    const before = await h.grab.list(movie)
    const out = await h.grab.join(movie, '1337x')
    expect(h.searchOptions.at(-1)).toMatchObject({ site: '1337x' })
    expect(out.added).toBe(1)
    expect(out.list.waiting).toEqual([])
    expect(out.list.rows.map((r) => r.rawName)).toEqual(['Dune.Part.Two.2024.2160p.WEB-DL', 'Dune.Part.Two.2024.720p.WEB-DL'])
    expect(out.list.rows.map((r) => r.best)).toEqual([true, false])
    // the row that was there keeps its id, so the screen keeps what it knows about it
    expect(out.list.rows[1]!.id).toBe(before.rows[0]!.id)
  })

  it('the joined list is the one a pick finds, joined rows included', async () => {
    waitingSite()
    await h.grab.list(movie)
    const { list } = await h.grab.join(movie, '1337x')
    await h.grab.pick(movie, list.rows[0]!.id)
    expect(h.enqueued[0]?.release).toMatchObject({ site: '1337x' })
    // and a row of the list before the join still works
    h.queued.clear()
    expect((await h.grab.pick(movie, list.rows[1]!.id)).status).toBe('queued')
  })

  it('a site that is still waiting after the join stays on the list of waiting sites; a second join adds to the first', async () => {
    waitingSite()
    await h.grab.list(movie)
    h.results = (_q, options) => {
      if (options?.site === '1337x') {
        options.onWaiting?.('1337x')
        return []
      }
      return [lime]
    }
    const first = await h.grab.join(movie, '1337x')
    expect(first).toMatchObject({ added: 0 })
    expect(first.list.waiting).toEqual(['1337x'])
    h.results = (_q, options) => (options?.site === '1337x' ? [x] : [lime])
    const second = await h.grab.join(movie, '1337x')
    expect(second.added).toBe(1)
    expect(second.list.waiting).toEqual([])
    expect(second.list.rows).toHaveLength(2)
  })

  it('a join with no list (never made, or older than 30 minutes) is NOT_FOUND', async () => {
    waitingSite()
    await expect(h.grab.join(movie, '1337x')).rejects.toMatchObject({ code: 'NOT_FOUND' })
    await h.grab.list(movie)
    h.clock.now += 30 * 60 * 1000 + 1
    await expect(h.grab.join(movie, '1337x')).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('changing the filters ranks the copies already found for them, asking no site; a later join keeps them', async () => {
    waitingSite()
    await expect(h.grab.rerank(movie, { resolution: '2160p', spoken: null })).rejects.toMatchObject({ code: 'NOT_FOUND' })
    const before = await h.grab.list(movie)
    const original: SpokenLanguage[] = [{ lang: 'original', need: 'must' }]
    expect(before.filters).toMatchObject({ defaults: { resolution: '1080p', spoken: original }, wants: { resolution: '1080p', spoken: original } })
    const asked = h.searches.length
    const wants: ListWants = { resolution: '2160p', spoken: [{ lang: 'fr', need: 'must' }] }
    const after = await h.grab.rerank(movie, wants)
    expect(h.searches).toHaveLength(asked)
    expect(h.rankInputs.at(-1)?.wants).toEqual(wants)
    expect(after.filters?.wants).toEqual(wants)
    expect(after.rows.map((r) => r.id)).toEqual(before.rows.map((r) => r.id))
    const { list } = await h.grab.join(movie, '1337x')
    expect(h.rankInputs.at(-1)?.wants).toEqual(wants)
    expect(list.filters?.wants).toEqual(wants)
  })

  describe('Auto', () => {
    // Only the cap is faked; microtasks are let run with setImmediate, which stays real.
    beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }))
    afterEach(() => vi.useRealTimers())
    const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
    const passCheck = (state: 'passed' | 'failed') => h.events.emit('cloudflare.check', { site: '1337x', state })
    const watchProgress = () => {
      const seen: string[] = []
      h.events.subscribe((event, payload) => {
        if (event === 'grab.progress') {
          const p = payload as EventMap['grab.progress']
          seen.push(p.checks.length > 0 ? `${p.phase}:${p.checks.join(',')}` : p.phase)
        }
      })
      return seen
    }
    const snapshots = () => {
      const seen: EventMap['grab.progress'][] = []
      h.events.subscribe((event, payload) => {
        if (event === 'grab.progress') seen.push(payload as EventMap['grab.progress'])
      })
      return seen
    }

    it('waits for the site left out, and includes its copies when the check passes within the cap', async () => {
      waitingSite()
      const progress = watchProgress()
      const done = h.grab.auto(movie)
      await settle()
      expect(h.enqueued).toHaveLength(0)
      expect(progress).toEqual(['searching', 'searching', 'searching', 'searching:1337x', 'waiting:1337x'])
      await vi.advanceTimersByTimeAsync(AUTO_WAIT_MS - 1_000)
      expect(h.enqueued).toHaveLength(0)
      passCheck('passed')
      expect(await done).toMatchObject({ status: 'queued' })
      expect(h.searchOptions.at(-1)).toMatchObject({ site: '1337x' })
      expect(h.enqueued[0]?.release).toMatchObject({ site: '1337x', rawName: 'Dune.Part.Two.2024.2160p.WEB-DL' })
      expect(progress.at(-1)).toBe('over')
    })

    it('a check passed while the other sites are still answering is not lost', async () => {
      dune()
      h.results = (_q, options) => {
        if (options?.site === '1337x') return [x]
        options?.onWaiting?.('1337x')
        passCheck('passed') // the person solved it before the other sites finished
        return [lime]
      }
      expect(await h.grab.auto(movie)).toMatchObject({ status: 'queued' })
      expect(h.enqueued[0]?.release).toMatchObject({ site: '1337x' })
    })

    it('picks among what arrived once the cap has passed, without the late site', async () => {
      waitingSite()
      const done = h.grab.auto(movie)
      await settle()
      await vi.advanceTimersByTimeAsync(AUTO_WAIT_MS - 1)
      expect(h.enqueued).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      expect(await done).toMatchObject({ status: 'queued' })
      expect(h.enqueued[0]?.release).toMatchObject({ site: 'LimeTorrents' })
      expect(h.searchOptions.every((o) => o?.site !== '1337x')).toBe(true)
    })

    it('a check that fails ends the wait at once', async () => {
      waitingSite()
      const done = h.grab.auto(movie)
      await settle()
      passCheck('failed')
      expect(await done).toMatchObject({ status: 'queued' })
      expect(h.enqueued[0]?.release).toMatchObject({ site: 'LimeTorrents' })
    })

    it('finding nothing only because a site waited says so, after the cap', async () => {
      dune()
      h.results = (_q, options) => {
        options?.onWaiting?.('1337x')
        return []
      }
      const done = h.grab.auto(movie)
      await settle()
      await vi.advanceTimersByTimeAsync(AUTO_WAIT_MS)
      expect(await done).toEqual({ status: 'noMatch', title: 'Dune: Part Two', waiting: ['1337x'] })
    })

    it('does not wait when every site answered', async () => {
      dune()
      h.results = () => [lime]
      const progress = watchProgress()
      expect(await h.grab.auto(movie)).toMatchObject({ status: 'queued' })
      expect(progress).toEqual(['searching', 'over'])
    })

    it('the answer to its format question does not wait for the left-out site a second time', async () => {
      waitingSite()
      h.askFirst.add('Dune.Part.Two.2024.720p.WEB-DL')
      const first = h.grab.auto(movie)
      await settle()
      await vi.advanceTimersByTimeAsync(AUTO_WAIT_MS)
      expect(await first).toMatchObject({ status: 'needsConfirm' })
      const asked = h.searches.length
      // no timer is advanced: a second wait would never end
      expect(await h.grab.auto(movie, undefined, undefined, 'best')).toMatchObject({ status: 'queued' })
      expect(h.searches).toHaveLength(asked)
      expect(h.enqueued[0]?.release).toMatchObject({ site: 'LimeTorrents' })
    })

    it('counts the sites that answered; the one left out for its check is not counted, so it never reads N of N', async () => {
      waitingSite()
      h.sites = ['LimeTorrents', 'Knaben', '1337x']
      const seen = snapshots()
      const done = h.grab.auto(movie)
      await settle()
      const waiting = seen.at(-1)!
      expect(waiting).toMatchObject({ phase: 'waiting', total: 3, done: 2, searching: [], checks: ['1337x'] })
      expect(waiting.pickAt).toBe(h.clock.now + AUTO_WAIT_MS)
      // every report on the way: the tally starts at 0 of 3 and never claims 3 of 3 while the check is pending
      expect(seen.filter((p) => p.total > 0).every((p) => p.done < p.total)).toBe(true)
      expect(seen[1]).toMatchObject({ phase: 'searching', total: 3, done: 0, searching: ['LimeTorrents', 'Knaben', '1337x'] })
      passCheck('passed')
      await done
      expect(seen.at(-1)).toMatchObject({ phase: 'over', total: 3, done: 3, searching: [], checks: [], pickAt: null })
    })

    it('a site whose check was not passed is given up on and counts as done', async () => {
      waitingSite()
      const seen = snapshots()
      const first = h.grab.auto(movie)
      await settle()
      passCheck('failed')
      await first
      expect(seen.at(-1)).toMatchObject({ phase: 'over', total: 2, done: 2, checks: [] })
    })

    it('says nothing about a join, so the loaded list stays still', async () => {
      waitingSite()
      await h.grab.list(movie)
      const seen = snapshots()
      await h.grab.join(movie, '1337x')
      expect(seen).toEqual([])
    })

    it('Interactive reports the sites it asks as they answer, then over', async () => {
      dune()
      h.sites = ['LimeTorrents', '1337x']
      h.results = (_q, options) => {
        options?.onWaiting?.('1337x')
        return [lime]
      }
      const seen = snapshots()
      const list = await h.grab.list(movie)
      expect(seen.map((p) => [p.phase, p.done, p.total, p.checks])).toEqual([
        ['searching', 0, 2, []],
        ['searching', 1, 2, []],
        ['searching', 1, 2, ['1337x']],
        ['over', 1, 2, ['1337x']]
      ])
      expect(list.sites).toEqual(['LimeTorrents', '1337x'])
    })

    it('counts nothing when the indexers name no site', async () => {
      dune()
      h.results = () => [lime]
      const seen = snapshots()
      await h.grab.auto(movie)
      expect(seen.every((p) => p.total === 0)).toBe(true)
    })
  })
})

describe('the same copy listed by two sites', () => {
  const hash = 'abcdef0123456789abcdef0123456789abcdef01'
  const copy = (site: string, seeders: number, sizeBytes: number | null) =>
    raw('Dune.Part.Two.2024.1080p.WEB-DL', seeders, { site, definitionId: site.toLowerCase(), infohash: hash, magnet: null, sizeBytes })

  it('is one row, with the seeders of the better-seeded sighting and a size either site knew', async () => {
    dune()
    // 1337x answers first (217 seeders, no size read yet); Knaben's sighting has more seeders and the size.
    h.results = () => [copy('1337x', 217, null), copy('Knaben', 413, 3_000_000_000)]
    const list = await h.grab.list(movie)
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ site: 'Knaben', sizeBytes: 3_000_000_000 })
    expect(h.rankInputs.at(-1)?.releases.map((r) => r.seeders)).toEqual([413])
  })

  it('keeps the first site when it has more seeders, and still takes the size from the other', async () => {
    dune()
    h.results = () => [copy('1337x', 500, null), copy('Knaben', 413, 3_000_000_000)]
    const list = await h.grab.list(movie)
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ site: '1337x', sizeBytes: 3_000_000_000 })
  })

  it('Auto takes the copy a size makes acceptable even when the better-seeded site gave no size', async () => {
    dune()
    h.results = () => [copy('1337x', 500, null), copy('Knaben', 413, 3_000_000_000)]
    const out = await h.grab.auto(movie)
    expect(out.status).toBe('queued')
    expect(h.enqueued[0]?.release).toMatchObject({ site: '1337x', sizeBytes: 3_000_000_000 })
  })

  it('a copy a site joins later is merged the same way', async () => {
    dune()
    h.results = (_q, options) => (options?.site === '1337x' ? [copy('1337x', 900, 3_000_000_000)] : [copy('Knaben', 413, null)])
    h.results = ((base) => (q: Parameters<typeof base>[0], options?: Parameters<typeof base>[1]) => {
      options?.onWaiting?.('1337x')
      return base(q, options)
    })(h.results)
    await h.grab.list(movie)
    const { list, added } = await h.grab.join(movie, '1337x')
    expect(list.rows).toHaveLength(1)
    expect(list.rows[0]).toMatchObject({ site: '1337x', sizeBytes: 3_000_000_000 })
    expect(added).toBe(0)
  })
})

describe('details pages for rows that would be dropped anyway', () => {
  it('hands the sites a test that says no to another title and yes to the movie asked for', async () => {
    dune()
    h.results = () => []
    await h.grab.list(movie)
    const accept = h.searchOptions[0]?.accept
    expect(accept).toBeTypeOf('function')
    expect(accept!('Dune.Part.Two.2024.1080p.WEB-DL')).toBe(true)
    expect(accept!('Dune.1984.1080p.BluRay')).toBe(false)
    expect(accept!('Some.Other.Film.2019.720p')).toBe(false)
  })
})

describe('the VPN warning before a direct torrent', () => {
  const grabbable = (): void => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
  }

  it('queues without a word when the address is in the VPN list', async () => {
    grabbable()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = false
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.vpn.asked).toBe(1)
  })

  it('asks first, and queues nothing, when no VPN is seen', async () => {
    grabbable()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    expect(await h.grab.auto(movie)).toEqual({ status: 'needsVpnConfirm', title: 'Dune: Part Two' })
    expect(h.enqueued).toEqual([])
  })

  it('queues once the person goes on anyway, without asking the guard again', async () => {
    grabbable()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    expect((await h.grab.auto(movie, undefined, true)).status).toBe('queued')
    expect(h.vpn.asked).toBe(0)
    expect(h.enqueued).toHaveLength(1)
  })

  it('going on after the warning queues from the copies already found, without searching again', async () => {
    grabbable()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    expect((await h.grab.auto(movie)).status).toBe('needsVpnConfirm')
    const asked = h.searches.length
    expect((await h.grab.auto(movie, undefined, true)).status).toBe('queued')
    expect(h.searches).toHaveLength(asked)
  })

  it('never checks in debrid mode', async () => {
    grabbable()
    h.settings.downloadMethod = 'debrid'
    h.vpn.warn = true
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.vpn.asked).toBe(0)
  })

  it('never checks for YouTube Music songs, whatever the download method is', async () => {
    meteora()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    expect((await h.grab.auto(songT)).status).toBe('queued')
    expect(h.enqueued[0]?.method).toBe('ytmusic')
    expect(h.vpn.asked).toBe(0)
  })

  it('also asks for a copy picked from the list', async () => {
    grabbable()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    const list = await h.grab.list(movie)
    const id = list.bestId!
    expect(await h.grab.pick(movie, id)).toEqual({ status: 'needsVpnConfirm', title: 'Dune: Part Two' })
    expect((await h.grab.pick(movie, id, true)).status).toBe('queued')
  })
})

describe('a best copy whose format is unsure (Auto, video)', () => {
  const unsure = 'Dune.Part.Two.2024.1080p.WEB-DL-GUESS'
  const named = 'Dune.Part.Two.2024.1080p.WEB-DL.x265-NAMED'

  it('queues nothing and puts the unsure copy next to the best confirmed one', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400), raw(named, 40)]
    const out = await h.grab.auto(movie)
    expect(out).toMatchObject({ status: 'needsConfirm', title: 'Dune: Part Two', more: 0 })
    if (out.status !== 'needsConfirm') throw new Error('expected a question')
    expect(out.unsure.guessedCodec).toEqual({ codec: 'hevc', confidence: 'high' })
    expect(out.confirmed).not.toBeNull()
    expect(out.confirmed?.sizeBytes).toBe(raw(named, 40).sizeBytes)
    expect(out.unsure.site).toBe(raw(unsure, 400).site)
    expect(out.confirmed?.site).toBe(raw(named, 40).site)
    expect(h.enqueued).toEqual([])
  })

  it('"best" takes the best copy, "confirmed" the best copy whose name states the format', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400), raw(named, 40)]
    expect((await h.grab.auto(movie, undefined, undefined, 'best')).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: unsure } })
    expect((await h.grab.auto(movie, undefined, undefined, 'confirmed')).status).toBe('queued')
    expect(h.enqueued[1]).toMatchObject({ release: { rawName: named } })
  })

  it('a remembered "best" takes it without asking, a remembered "confirmed" takes the other one', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400), raw(named, 40)]
    h.settings.quality.unsure = 'best'
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: unsure } })
    h.settings.quality.unsure = 'confirmed'
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.enqueued[1]).toMatchObject({ release: { rawName: named } })
  })

  it('an answer given in the window wins over the remembered one', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400), raw(named, 40)]
    h.settings.quality.unsure = 'confirmed'
    expect((await h.grab.auto(movie, undefined, undefined, 'best')).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: unsure } })
  })

  it('with only unsure copies the question has no confirmed side, and "confirmed" is no good match', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400)]
    expect(await h.grab.auto(movie)).toMatchObject({ status: 'needsConfirm', confirmed: null })
    expect(await h.grab.auto(movie, undefined, undefined, 'confirmed')).toEqual({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] })
    h.settings.quality.unsure = 'confirmed'
    expect(await h.grab.auto(movie)).toEqual({ status: 'noMatch', title: 'Dune: Part Two', waiting: [] })
    h.settings.quality.unsure = 'best'
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.enqueued).toHaveLength(1)
  })

  it('a best copy whose name states the format never asks, even with "confirmed" remembered', async () => {
    dune()
    h.results = () => [raw(named, 400), raw(unsure, 40)]
    h.askFirst.add(unsure)
    h.settings.quality.unsure = 'confirmed'
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: named } })
  })

  it('"get it again?" comes first, and the answer is kept when the format is asked afterwards', async () => {
    dune()
    addHistory(h.db, { kind: 'movie', tmdbId: 1 })
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400)]
    expect((await h.grab.auto(movie)).status).toBe('needsChoice')
    expect((await h.grab.auto(movie, 'again')).status).toBe('needsConfirm')
    expect((await h.grab.auto(movie, 'again', undefined, 'best')).status).toBe('queued')
  })

  it('a season pack that is unsure asks once for the whole season', async () => {
    bear()
    h.askFirst.add('The.Bear.S02.1080p.COMPLETE')
    h.results = () => [s2pack]
    expect(await h.grab.auto(seasonT(2))).toMatchObject({ status: 'needsConfirm', title: 'The Bear — Season 2', confirmed: null })
    expect(h.enqueued).toEqual([])
    expect((await h.grab.auto(seasonT(2), undefined, undefined, 'best')).status).toBe('queued')
  })

  it('episodes fetched one by one: one question, "confirmed" skips the unsure ones', async () => {
    bear([season(1, 3)])
    h.askFirst.add('The.Bear.S01E02.1080p')
    h.askFirst.add('The.Bear.S01E03.1080p')
    h.results = () => [raw('The.Bear.S01E01.1080p', 300), raw('The.Bear.S01E02.1080p', 300), raw('The.Bear.S01E03.1080p', 300)]
    expect(await h.grab.auto(seasonT(1))).toMatchObject({ status: 'needsConfirm', confirmed: null, more: 1 })
    const out = await h.grab.auto(seasonT(1), undefined, undefined, 'confirmed')
    expect(out.status).toBe('queued')
    expect(h.enqueued.flatMap((r) => r.items.map((i) => i.episode)).sort()).toEqual([1])
  })

  it('the answer is ranked from the copies found for the question: the sites are not asked again', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400), raw(named, 40)]
    expect((await h.grab.auto(movie)).status).toBe('needsConfirm')
    const asked = h.searches.length
    h.results = () => {
      throw new Error('searched again')
    }
    expect((await h.grab.auto(movie, undefined, undefined, 'confirmed')).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: named } })
    expect(h.searches).toHaveLength(asked)
  })

  it('a season answer reuses the season search too', async () => {
    bear()
    h.askFirst.add('The.Bear.S02.1080p.COMPLETE')
    h.results = () => [s2pack]
    expect((await h.grab.auto(seasonT(2))).status).toBe('needsConfirm')
    const asked = h.searches.length
    expect((await h.grab.auto(seasonT(2), undefined, undefined, 'best')).status).toBe('queued')
    expect(h.searches).toHaveLength(asked)
  })

  it('an answer given after ASKED_TTL_MS searches again; the kept copies serve one answer only', async () => {
    dune()
    h.askFirst.add(unsure)
    h.results = () => [raw(unsure, 400), raw(named, 40)]
    await h.grab.auto(movie)
    h.clock.now += ASKED_TTL_MS + 1
    const asked = h.searches.length
    expect((await h.grab.auto(movie, undefined, undefined, 'best')).status).toBe('queued')
    expect(h.searches.length).toBeGreaterThan(asked)
    h.queued.clear()
    const again = h.searches.length
    await h.grab.auto(movie, undefined, undefined, 'best')
    expect(h.searches.length).toBeGreaterThan(again)
  })
})

describe('a near miss when nothing fits (Auto, video)', () => {
  const close = 'Dune.Part.Two.2024.JPN.ITA.1080p.WEB-DL.x264-FEW'

  it('asks before taking it, then queues exactly that copy on yes with no new search', async () => {
    dune()
    h.nearMiss.set(close, { language: 'ja', fewSharers: true, tooBig: false, extraLanguages: ['it'] })
    h.results = () => [raw(close, 3), raw('Dune.Part.Two.2024.1080p.WEB-DL.x264-NONE', 2)]
    const out = await h.grab.auto(movie)
    expect(out).toMatchObject({ status: 'needsNearMiss', title: 'Dune: Part Two', nearMiss: { fewSharers: true, extraLanguages: ['it'] } })
    if (out.status !== 'needsNearMiss' || !('nearMiss' in out)) throw new Error('expected an offer')
    expect(out.copy.site).toBe(raw(close, 3).site)
    expect(h.enqueued).toEqual([])
    const asked = h.searches.length
    expect((await h.grab.auto(movie, undefined, undefined, undefined, out.id)).status).toBe('queued')
    expect(h.searches).toHaveLength(asked)
    expect(h.enqueued).toHaveLength(1)
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: close } })
  })

  it('without a near miss the answer is still no good match', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL.x264-FEW', 3)]
    expect((await h.grab.auto(movie)).status).toBe('noMatch')
  })
})

describe('the picture each Downloads row is queued with', () => {
  const poster = 'babi-img://tmdb/w342/dune.jpg'

  it('a movie: its poster, on Auto and on a picked copy', async () => {
    dune({ posterUrl: poster })
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 300), raw('Dune.Part.Two.2024.720p', 100)]
    await h.grab.auto(movie)
    const list = await h.grab.list(movie)
    await h.grab.pick(movie, list.rows[1]!.id)
    expect(h.enqueued.map((r) => r.artwork)).toEqual([poster, poster])
  })

  it('a movie TMDB has no poster for: none', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p', 300)]
    await h.grab.auto(movie)
    expect(h.enqueued[0]?.artwork).toBeNull()
  })

  it('every row of a show: the show poster', async () => {
    bear([season(1, 2), season(2, 2)])
    h.tmdb.shows.get(showT)!.posterUrl = 'babi-img://tmdb/w342/bear.jpg'
    h.results = (q) => (q.season === 1 ? [raw('The.Bear.S01.1080p', 100)] : [raw('The.Bear.S02.1080p', 100)])
    await h.grab.auto(showTarget)
    expect(h.enqueued.map((r) => r.artwork)).toEqual(['babi-img://tmdb/w342/bear.jpg', 'babi-img://tmdb/w342/bear.jpg'])
  })

  it('an album, and a song: the cover of the album it was picked from', async () => {
    meteora()
    h.music.albums.get('alb-1')!.coverUrl = 'babi-img://music/cover/alb-1'
    await h.grab.auto(albumT)
    await h.grab.auto(songT)
    expect(h.enqueued.map((r) => r.artwork)).toEqual(['babi-img://music/cover/alb-1', 'babi-img://music/cover/alb-1'])
  })
})

describe("Auto's next copies (fallbacks)", () => {
  it('hands the queue the next usable copies of a movie, best first, after the pick', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300), raw('Dune.Part.Two.2024.1080p.BluRay', 200), raw('Dune.Part.Two.2024.720p.WEB-DL', 40)]
    await h.grab.auto(movie)
    const req = h.enqueued[0]!
    expect(req.release).toMatchObject({ rawName: 'Dune.Part.Two.2024.1080p.WEB-DL' })
    expect(req.fallbacks?.map((r) => (r.source === 'torrent' ? r.rawName : null))).toEqual(['Dune.Part.Two.2024.1080p.BluRay', 'Dune.Part.Two.2024.720p.WEB-DL'])
  })

  it('never falls back to a copy whose format nobody was asked about when the pick states its format', async () => {
    dune()
    const unsure = 'Dune.Part.Two.2024.1080p.WEB-DL-GUESS'
    h.askFirst.add(unsure)
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL.x265-NAMED', 400), raw(unsure, 300)]
    await h.grab.auto(movie)
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: 'Dune.Part.Two.2024.1080p.WEB-DL.x265-NAMED' } })
    expect(h.enqueued[0]?.fallbacks).toBeUndefined()
  })

  it('gives a season pack only the copies that hold every one of its episodes', async () => {
    bear([season(3, 4, 3)])
    const pack = raw('The.Bear.S03.1080p.COMPLETE', 150)
    const other = raw('The.Bear.S03.720p.WEB-DL', 90)
    h.results = (q) => (q.episode === undefined ? [pack, other, raw('The.Bear.S03E01.1080p', 60)] : [])
    await h.grab.auto(seasonT(3))
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([1, 2, 3])
    expect(h.enqueued[0]?.fallbacks?.map((r) => (r.source === 'torrent' ? r.rawName : null))).toEqual(['The.Bear.S03.720p.WEB-DL'])
  })
})

describe("Auto's log line", () => {
  it('says what Auto found and which copy it picked', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {})
    try {
      dune()
      h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300), raw('Dune.Part.Two.2024.1080p.BluRay', 200)]
      await h.grab.auto(movie)
      const lines = info.mock.calls.map((call) => String(call[0])).filter((line) => line.startsWith('[grab]'))
      expect(lines).toHaveLength(1)
      expect(lines[0]).toMatch(/^\[grab\] Auto ".*": \d+ copies found in \d+\.\d s; picked "Dune\.Part\.Two\.2024\.1080p\.WEB-DL" from FakeSite \(1\.9 GB\), 1 next copy$/)
    } finally {
      info.mockRestore()
    }
  })
})

describe('languages around Auto (video)', () => {
  const four: LanguageRequest = {
    audio: [
      { lang: 'en', need: 'must' },
      { lang: 'fr', need: 'must' },
      { lang: 'es', need: 'must' },
      { lang: 'de', need: 'must' }
    ],
    playsFirst: 'en',
    subtitles: []
  }

  it('warns before searching when the must-have languages will probably find nothing, and searches on "anyway" or with the suggestion', async () => {
    dune({ originalLanguage: 'en' })
    h.results = () => [raw('Dune.Part.Two.2024.MULTI.1080p', 300)]
    const out = await h.grab.auto(movie, undefined, undefined, undefined, undefined, four)
    expect(out).toMatchObject({ status: 'unlikelyLanguages', title: 'Dune: Part Two', warning: { reason: 'many', languages: ['es', 'de'], keep: ['en', 'fr'] } })
    expect(h.searches).toEqual([])
    if (out.status !== 'unlikelyLanguages') throw new Error('expected a warning')
    expect(out.warning.suggestion.audio).toEqual([
      { lang: 'en', need: 'must' },
      { lang: 'fr', need: 'must' },
      { lang: 'es', need: 'nice' },
      { lang: 'de', need: 'nice' }
    ])
    expect((await h.grab.auto(movie, undefined, undefined, undefined, undefined, four, true)).status).toBe('queued')
    expect((await h.grab.auto(movie, 'again', undefined, undefined, undefined, out.warning.suggestion)).status).toBe('queued')
    expect(h.enqueued[1]?.languages?.audio).toEqual(out.warning.suggestion.audio)
  })

  it('warns about a must-have that is neither the film’s language nor any site’s, and not when the sites are unknown', async () => {
    dune({ originalLanguage: 'en' })
    const italian: LanguageRequest = { audio: [{ lang: 'it', need: 'must' }], playsFirst: 'it', subtitles: [] }
    expect((await h.grab.auto(movie, undefined, undefined, undefined, undefined, italian)).status).toBe('noMatch')
    h.siteLanguages = ['en-US', 'fr-FR']
    expect(await h.grab.auto(movie, undefined, undefined, undefined, undefined, italian)).toMatchObject({ status: 'unlikelyLanguages', warning: { reason: 'rare', languages: ['it'], keep: [] } })
    const french: LanguageRequest = { audio: [{ lang: 'fr', need: 'must' }], playsFirst: 'fr', subtitles: [] }
    expect((await h.grab.auto(movie, undefined, undefined, undefined, undefined, french)).status).toBe('noMatch')
  })

  it('offers the closest copies when every copy lacks a must-have language, and queues the chosen one with no new search', async () => {
    dune({ originalLanguage: 'en' })
    h.missingMust.set('Dune.Part.Two.2024.FRENCH.1080p', ['en'])
    h.missingMust.set('Dune.Part.Two.2024.GERMAN.1080p', ['en'])
    h.results = () => [raw('Dune.Part.Two.2024.FRENCH.1080p', 300), raw('Dune.Part.Two.2024.GERMAN.1080p', 100), raw('Dune.Part.Two.2024.1080p', 2)]
    const out = await h.grab.auto(movie)
    expect(out).toMatchObject({ status: 'needsClosest', title: 'Dune: Part Two', musts: ['en'] })
    if (out.status !== 'needsClosest') throw new Error('expected closest copies')
    expect(out.copies).toMatchObject([{ missing: ['en'], left: 0 }, { missing: ['en'], left: 0 }])
    expect(h.enqueued).toEqual([])
    const asked = h.searches.length
    expect((await h.grab.auto(movie, undefined, undefined, undefined, out.copies[1]!.id)).status).toBe('queued')
    expect(h.searches).toHaveLength(asked)
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: 'Dune.Part.Two.2024.GERMAN.1080p' } })
  })

  it('season: brings a language miss to the closest copies too, one plan for every episode', async () => {
    bear([season(1, 2)])
    h.missingMust.set('The.Bear.S01.1080p.FRENCH', ['en'])
    h.results = () => [raw('The.Bear.S01.1080p.FRENCH', 300)]
    const out = await h.grab.auto(seasonT(1))
    expect(out).toMatchObject({ status: 'needsClosest', copies: [{ missing: ['en'], left: 0 }] })
    if (out.status !== 'needsClosest') throw new Error('expected closest copies')
    expect((await h.grab.auto(seasonT(1), undefined, undefined, undefined, out.copies[0]!.id)).status).toBe('queued')
    expect(h.enqueued[0]?.items.map((i) => i.episode)).toEqual([1, 2])
  })

  it('asks before taking a copy whose name gives other subtitles than the wanted ones, and takes it on yes', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.VOSTFR', 300), raw('Dune.Part.Two.2024.1080p.ENG.SUB', 2)]
    const out = await h.grab.auto(movie)
    expect(out).toMatchObject({ status: 'needsSubtitles', title: 'Dune: Part Two', missing: ['en'] })
    if (out.status !== 'needsSubtitles') throw new Error('expected the subtitles question')
    expect(h.enqueued).toEqual([])
    expect((await h.grab.auto(movie, undefined, undefined, undefined, out.id)).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: 'Dune.Part.Two.2024.1080p.VOSTFR' } })
  })

  it('takes a comparable copy that has the wanted subtitles instead, and never asks when names say nothing about subtitles', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.1080p.VOSTFR', 300), raw('Dune.Part.Two.2024.1080p.ENG.SUB', 100)]
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: 'Dune.Part.Two.2024.1080p.ENG.SUB' } })
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
    expect((await h.grab.auto(movie, 'again')).status).toBe('queued')
  })

  describe('what the languages window starts from', () => {
    const insert = (target: GrabTarget, languages: LanguageRequest): void => {
      h.db
        .prepare(`INSERT INTO downloads (title, media, target, method, state, position, languages, created_at, updated_at) VALUES ('x', 'tv', ?, 'torrent', 'done', 0, ?, '', '')`)
        .run(JSON.stringify(target), JSON.stringify(languages))
    }

    it('the saved languages, and the show’s last ones when they differ', async () => {
      bear()
      const mine = { audio: h.settings.languages.audio, playsFirst: h.settings.languages.playsFirst, subtitles: h.settings.languages.subtitles }
      expect(await h.grab.languages(seasonT(2))).toEqual({ ask: true, title: 'The Bear — Season 2', originalLanguage: null, mine, previous: null })
      const both: LanguageRequest = { audio: [{ lang: 'en', need: 'must' }, { lang: 'fr', need: 'must' }], playsFirst: 'fr', subtitles: [] }
      insert(seasonT(1), both)
      expect(await h.grab.languages(seasonT(2))).toMatchObject({ mine, previous: { languages: both, season: 1 } })
      expect((await h.grab.languages(showTarget)).previous).toMatchObject({ season: 1 })
      // the same request as the saved one: nothing to offer
      insert(ep(1, 2), mine)
      expect((await h.grab.languages(seasonT(2))).previous).toBeNull()
    })
  })
})

describe("Auto's decision without a download (grab.decide)", () => {
  const close = 'Dune.Part.Two.2024.JPN.ITA.1080p.WEB-DL.x264-FEW'

  it('names the copy Auto would queue and queues nothing, without the VPN question', async () => {
    dune()
    h.settings.downloadMethod = 'torrent'
    h.vpn.warn = true
    h.results = () => [raw('Dune.Part.Two.2024.1080p.WEB-DL', 300), raw('Dune.Part.Two.2024.720p.HDTV', 40)]
    const out = await h.grab.decide(movie)
    expect(out).toMatchObject({
      status: 'picked',
      title: 'Dune: Part Two',
      copies: [{ target: movie, method: 'torrent', name: 'Dune.Part.Two.2024.1080p.WEB-DL', site: raw('x').site, items: [{ title: 'Dune: Part Two', season: null, episode: null }] }]
    })
    expect(h.enqueued).toEqual([])
    expect(h.vpn.asked).toBe(0)
  })

  it('is the very copy a real Auto then queues', async () => {
    dune()
    h.results = () => [raw('Dune.Part.Two.2024.720p.HDTV', 40), raw('Dune.Part.Two.2024.1080p.WEB-DL', 300)]
    const out = await h.grab.decide(movie)
    if (out.status !== 'picked') throw new Error('expected a pick')
    expect((await h.grab.auto(movie)).status).toBe('queued')
    expect(h.enqueued.map((r) => r.release.source === 'torrent' && r.release.rawName)).toEqual(out.copies.map((c) => c.name))
  })

  it('a whole show: one copy per season, each for its season', async () => {
    bear([season(1, 2), season(2, 2)])
    h.results = (q) => (q.season === 1 ? [raw('The.Bear.S01.1080p', 100)] : [raw('The.Bear.S02.1080p', 100)])
    const out = await h.grab.decide(showTarget)
    if (out.status !== 'picked') throw new Error('expected a pick')
    expect(out.copies.map((c) => [c.target, c.name, c.items.map((i) => [i.season, i.episode])])).toEqual([
      [seasonT(1), 'The.Bear.S01.1080p', [[1, 1], [1, 2]]],
      [seasonT(2), 'The.Bear.S02.1080p', [[2, 1], [2, 2]]]
    ])
    expect(h.enqueued).toEqual([])
  })

  it('answers no good match as Auto does', async () => {
    bear([season(1, 2)])
    expect((await h.grab.decide(showTarget)).status).toBe('noMatch')
  })

  it('answers the near miss Auto would offer, but keeps nothing a later Auto could take', async () => {
    dune()
    h.nearMiss.set(close, { language: 'ja', fewSharers: true, tooBig: false, extraLanguages: ['it'] })
    h.results = () => [raw(close, 3), raw('Dune.Part.Two.2024.1080p.WEB-DL.x264-NONE', 2)]
    const out = await h.grab.decide(movie)
    if (out.status !== 'needsNearMiss') throw new Error('expected an offer')
    expect((await h.grab.auto(movie, undefined, undefined, undefined, out.id)).status).toBe('needsNearMiss')
    expect(h.enqueued).toEqual([])
  })

  it('leaves the question a real Auto asked to be answered', async () => {
    dune()
    h.nearMiss.set(close, { language: 'ja', fewSharers: true, tooBig: false, extraLanguages: ['it'] })
    h.results = () => [raw(close, 3), raw('Dune.Part.Two.2024.1080p.WEB-DL.x264-NONE', 2)]
    const asked = await h.grab.auto(movie)
    if (asked.status !== 'needsNearMiss') throw new Error('expected an offer')
    expect((await h.grab.decide(movie)).status).toBe('needsNearMiss')
    expect((await h.grab.auto(movie, undefined, undefined, undefined, asked.id)).status).toBe('queued')
    expect(h.enqueued[0]).toMatchObject({ release: { rawName: close } })
  })
})
