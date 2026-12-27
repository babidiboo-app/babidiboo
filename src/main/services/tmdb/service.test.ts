import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import type { Language } from '@shared/types'
import { fixture, replay, type ReplayStep } from '@test/helpers/http'
import { createTestDb } from '@test/helpers/db'
import { createPoliteClient } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import type { RawCombinedCredits, RawCredit, RawMovie, RawMovieResult, RawPage, RawSeason, RawShow } from './raw'
import { TMDB_EMBEDDED_TOKEN } from './embedded-key'
import { createTmdbService } from './service'

const API = 'https://api.themoviedb.org/3'
const json = <T>(name: string): T => JSON.parse(fixture('tmdb', name)) as T

interface Setup {
  steps?: ReplayStep[]
  language?: Language
  /** The "Titles and posters" setting; default ON like the app. */
  originalTitles?: boolean
  key?: string | null
  /** Local-time midnight of this date is "now". */
  today?: string
  /** The title list mistyped searches are read against; none by default. */
  titles?: { movies: string[]; shows: string[] }
}

function setup({ steps = [], language = 'en', originalTitles = true, key = null, today = '2026-10-20', titles = { movies: [], shows: [] } }: Setup = {}) {
  const db = createTestDb()
  const script = replay(steps)
  const http = createPoliteClient({ transport: script.transport, sleep: async () => {}, baseDelayMs: 1, maxRetries: 2 })
  const state = { language, originalTitles, key, clock: new Date(`${today}T12:00:00`) }
  const settings = { get: () => ({ language: state.language, originalTitles: state.originalTitles }), secret: () => state.key } as unknown as ServiceDeps['settings']
  const service = createTmdbService({ db, http, settings } as ServiceDeps, { now: () => state.clock, titles })
  const markMovie = (tmdbId: number) =>
    db.prepare("INSERT INTO history (item_kind, tmdb_id, title, method, dest_path, downloaded_at) VALUES ('movie', ?, 't', 'torrent', '/x', 'now')").run(tmdbId)
  const markEpisode = (tmdbId: number, season: number, episode: number) =>
    db
      .prepare(
        "INSERT INTO history (item_kind, tmdb_id, season, episode, title, method, dest_path, downloaded_at) VALUES ('episode', ?, ?, ?, 't', 'torrent', '/x', 'now')"
      )
      .run(tmdbId, season, episode)
  return { service, script, state, markMovie, markEpisode }
}

const movieSearchSteps = (language = 'en-US'): ReplayStep[] => [
  { url: `${API}/search/movie?query=dune&include_adult=false&language=${language}`, body: fixture('tmdb', 'search-movie-dune.json') },
  { url: `${API}/genre/movie/list?language=${language}`, body: fixture('tmdb', 'genres-movie.json') }
]

const bearerOf = (headers: Record<string, string> | undefined) => headers?.authorization

describe('searchMovies', () => {
  it('maps hits: year, poster, rating, genres by name, not-out flag', async () => {
    const raw = json<RawPage<RawMovieResult>>('search-movie-dune.json')
    raw.results![1]!.release_date = '2026-12-15'
    raw.results![2]!.vote_count = 0
    const { service, script } = setup({ steps: [movieSearchSteps()[0]!, movieSearchSteps()[1]!].map((s, i) => (i === 0 ? { ...s, body: raw } : s)) })
    const hits = await service.searchMovies('  dune ')
    script.assertDone()
    expect(hits).toHaveLength(3)
    expect(hits[0]).toMatchObject({
      tmdbId: 438631,
      title: 'Dune',
      year: '2021',
      posterUrl: 'babi-img://tmdb/w342/v1tRXZ4JtD2Iv6fjkPvT4GiwslV.jpg',
      genres: ['Science Fiction', 'Adventure'],
      releaseDate: '2021-09-15',
      notOut: false,
      mark: 'none'
    })
    expect(hits[0]!.rating).toBeGreaterThan(7)
    expect(hits[2]).toMatchObject({ releaseDate: '2026-12-15', notOut: true })
    expect(hits[1]!.rating).toBeNull()
  })

  it('release day itself counts as out; a missing date is not "ahead"', async () => {
    const raw = json<RawPage<RawMovieResult>>('search-movie-dune.json')
    raw.results![0]!.release_date = '2026-10-20'
    raw.results![1]!.release_date = ''
    const [search, genres] = movieSearchSteps()
    const { service } = setup({ steps: [{ ...search!, body: raw }, genres!] })
    const hits = await service.searchMovies('dune')
    expect(hits[0]).toMatchObject({ notOut: false, year: '2026' })
    expect(hits[2]).toMatchObject({ releaseDate: null, year: '', notOut: false })
  })

  it('marks movies the app downloaded', async () => {
    const { service, markMovie } = setup({ steps: movieSearchSteps() })
    markMovie(693134)
    markMovie(693134)
    const hits = await service.searchMovies('dune')
    expect(hits.map((h) => h.mark)).toEqual(['none', 'none', 'downloaded'])
  })

  it('answers nothing, and asks nothing, for a blank query', async () => {
    const { service, script } = setup()
    expect(await service.searchMovies('   ')).toEqual([])
    expect(script.requests).toHaveLength(0)
  })

  it('answers an empty list without fetching genres when TMDB finds nothing', async () => {
    const { service, script } = setup({ steps: [{ url: /search\/movie/, body: { page: 1, results: [] } }] })
    expect(await service.searchMovies('zzzzzz')).toEqual([])
    script.assertDone()
  })

  it('asks TMDB in the app language', async () => {
    const { service, script } = setup({ language: 'fr', steps: movieSearchSteps('fr-FR') })
    await service.searchMovies('dune')
    script.assertDone()
  })

  it.each([
    ['de', 'de-DE'],
    ['nl', 'nl-NL']
  ] as const)('asks TMDB in %s for a %s app', async (language, locale) => {
    const { service, script } = setup({ language, steps: movieSearchSteps(locale) })
    await service.searchMovies('dune')
    script.assertDone()
  })

  const movie = (id: number, title: string, votes: number) => ({ id, title, original_title: title, vote_count: votes, release_date: '2005-09-16', genre_ids: [] })
  const ask = (query: string, results: unknown[]): ReplayStep => ({
    url: `${API}/search/movie?query=${query}&include_adult=false&language=en-US`,
    body: { page: 1, results }
  })
  const genres = (): ReplayStep => ({ url: `${API}/genre/movie/list?language=en-US`, body: fixture('tmdb', 'genres-movie.json') })

  describe('short words', () => {
    it('asks again without the short words and ranks both answers together', async () => {
      // TMDB leaves "Pride & Prejudice" (2005) out of "pride and prejudice" but finds it for "pride prejudice".
      const { service, script } = setup({
        steps: [
          ask('pride+and+prejudice', [movie(43818, 'Pride and Prejudice', 400), movie(58431, 'Pride and Prejudice and Zombies', 2000)]),
          ask('pride+prejudice', [movie(4348, 'Pride & Prejudice', 8000), movie(43818, 'Pride and Prejudice', 400)]),
          genres()
        ]
      })
      const hits = await service.searchMovies('pride and prejudice')
      script.assertDone()
      expect(hits.map((h) => h.tmdbId)).toEqual([4348, 43818, 58431])
    })

    it('keeps the first answer when the second search fails', async () => {
      const { service, script } = setup({
        steps: [ask('pride+and+prejudice', [movie(43818, 'Pride and Prejudice', 400)]), { ...ask('pride+prejudice', []), status: 404 }, genres()]
      })
      expect((await service.searchMovies('pride and prejudice')).map((h) => h.tmdbId)).toEqual([43818])
      script.assertDone()
    })

    it.each(['up', 'up ai', 'pride prejudice'])('asks once for "%s": no short word beside a longer one', async (query) => {
      const { service, script } = setup({ steps: [ask(query.replace(' ', '+'), [movie(1, 'Up', 9)]), genres()] })
      await service.searchMovies(query)
      script.assertDone()
    })
  })

  describe('typos (SPEC "Search and name matching")', () => {
    const films = { movies: ['Spider-Man: No Way Home', 'Interstellar', 'Spider-Man', 'Interstellar Wars', 'Numb'], shows: [] }

    it('asks TMDB for the title a mistyped search meant, from the bundled list', async () => {
      // TMDB answers nothing for "Spidreman".
      const { service, script } = setup({
        titles: films,
        steps: [ask('Spidreman', []), ask('Spider-Man', [movie(557, 'Spider-Man', 19000), movie(634649, 'Spider-Man: No Way Home', 20000)]), genres()]
      })
      const hits = await service.searchMovies('Spidreman')
      script.assertDone()
      expect(hits.map((h) => h.tmdbId)).toEqual([634649, 557])
    })

    it('adds the film meant to what TMDB found for the typed letters', async () => {
      // TMDB answers "Interstelar" with an obscure film of that very name and "Interstellar Wars", not Interstellar.
      const { service, script } = setup({
        titles: films,
        steps: [
          ask('Interstelar', [movie(1, 'Interstelar', 2), movie(2, 'Interstellar Wars', 30)]),
          ask('Interstellar', [movie(157336, 'Interstellar', 37000), movie(2, 'Interstellar Wars', 30)]),
          genres()
        ]
      })
      const hits = await service.searchMovies('Interstelar')
      script.assertDone()
      expect(hits.map((h) => h.tmdbId)).toEqual([1, 157336, 2])
    })

    it('keeps the first answer when asking for the title meant fails', async () => {
      const { service, script } = setup({
        titles: films,
        steps: [ask('Spidreman', [movie(9, 'Spidreman', 1)]), { ...ask('Spider-Man', []), status: 404 }, genres()]
      })
      expect((await service.searchMovies('Spidreman')).map((h) => h.tmdbId)).toEqual([9])
      script.assertDone()
    })

    it('asks once for a short name, which forgives no typo: "nums" never turns into "Numb"', async () => {
      const { service, script } = setup({ titles: films, steps: [ask('nums', [])] })
      expect(await service.searchMovies('nums')).toEqual([])
      script.assertDone()
    })
  })
})

describe('movieDetails', () => {
  const steps = (): ReplayStep[] => [
    { url: `${API}/movie/693134?append_to_response=credits&language=en-US`, body: fixture('tmdb', 'movie-693134-en.json') },
    { url: `${API}/collection/726871?language=en-US`, body: fixture('tmdb', 'collection-726871.json') },
    { url: `${API}/genre/movie/list?language=en-US`, body: fixture('tmdb', 'genres-movie.json') }
  ]

  it('gives overview, runtime, tagline, genres, director, cast, each name with its TMDB id', async () => {
    const { service } = setup({ steps: steps() })
    const d = await service.movieDetails(693134)
    expect(d).toMatchObject({
      tmdbId: 693134,
      title: 'Dune: Part Two',
      year: '2024',
      tagline: 'Long live the fighters.',
      runtimeMin: 167,
      genres: [
        { id: 878, name: 'Science Fiction' },
        { id: 12, name: 'Adventure' }
      ],
      director: [{ id: 137427, name: 'Denis Villeneuve', role: '', photoUrl: 'babi-img://tmdb/w185/xzQYqb4nR8xT7Zdw5itbEL9K3fd.jpg' }],
      notOut: false,
      mark: 'none'
    })
    expect(d.overview.length).toBeGreaterThan(50)
    expect(d.cast[0]).toEqual({
      id: 1190668,
      name: 'Timothée Chalamet',
      role: 'Paul Atreides',
      photoUrl: 'babi-img://tmdb/w185/dFxpwRpmzpVfP1zjluH68DeQhyj.jpg'
    })
  })

  it('lists the other movies of the series, oldest first, this one excluded', async () => {
    const { service, markMovie } = setup({ steps: steps() })
    markMovie(438631)
    const { collection } = await service.movieDetails(693134)
    expect(collection?.name).toBe('Dune Collection')
    expect(collection?.parts.map((p) => [p.tmdbId, p.mark, p.notOut])).toEqual([
      [438631, 'downloaded', false],
      [1170608, 'none', true]
    ])
  })

  it('still answers when the collection cannot be fetched', async () => {
    const [movie] = steps()
    const { service } = setup({ steps: [movie!, { url: /collection/, status: 404, body: { status_code: 34 } }] })
    const d = await service.movieDetails(693134)
    expect(d.title).toBe('Dune: Part Two')
    expect(d.collection).toBeNull()
  })

  it('has no collection when the movie belongs to none', async () => {
    const raw = json<RawMovie>('movie-693134-en.json')
    raw.belongs_to_collection = null
    const { service, script } = setup({ steps: [{ url: /\/movie\/693134/, body: raw }] })
    expect((await service.movieDetails(693134)).collection).toBeNull()
    script.assertDone()
  })

  it('follows the app language when asked for everything in it', async () => {
    const { service } = setup({
      language: 'fr',
      originalTitles: false,
      steps: [
        { url: `${API}/movie/693134?append_to_response=credits&language=fr-FR`, body: fixture('tmdb', 'movie-693134-fr.json') },
        { url: /collection\/726871\?language=fr-FR/, body: fixture('tmdb', 'collection-726871.json') },
        { url: /genre\/movie\/list\?language=fr-FR/, body: fixture('tmdb', 'genres-movie.json') }
      ]
    })
    const d = await service.movieDetails(693134)
    expect(d.title).toBe('Dune : Deuxième partie')
    expect(d.tagline).toBe('Longue vie à la Rébellion !')
  })

  it('borrows the English summary when the translation is empty', async () => {
    const fr = json<RawMovie>('movie-693134-fr.json')
    fr.overview = ''
    fr.tagline = ''
    fr.belongs_to_collection = null
    const { service, script } = setup({
      language: 'fr',
      originalTitles: false,
      steps: [
        { url: /language=fr-FR/, body: fr },
        { url: `${API}/movie/693134?append_to_response=credits&language=en-US`, body: fixture('tmdb', 'movie-693134-en.json') }
      ]
    })
    const d = await service.movieDetails(693134)
    script.assertDone()
    expect(d.title).toBe('Dune : Deuxième partie')
    expect(d.overview).toBe(json<RawMovie>('movie-693134-en.json').overview)
    expect(d.tagline).toBe('Long live the fighters.')
  })

  it('keeps the page when the English fallback fails', async () => {
    const fr = json<RawMovie>('movie-693134-fr.json')
    fr.overview = ''
    fr.belongs_to_collection = null
    const { service } = setup({ language: 'fr', steps: [{ url: /fr-FR/, body: fr }, { url: /en-US/, status: 500 }] })
    expect((await service.movieDetails(693134)).overview).toBe('')
  })

  it('tolerates a movie with almost nothing on TMDB', async () => {
    const { service } = setup({ steps: [{ url: /\/movie\/9/, body: { id: 9, title: 'Obscure', runtime: 0, genres: [], credits: {} } }] })
    expect(await service.movieDetails(9)).toMatchObject({
      title: 'Obscure',
      year: '',
      posterUrl: null,
      rating: null,
      runtimeMin: null,
      director: [],
      cast: [],
      collection: null,
      overview: ''
    })
  })
})

describe('shows', () => {
  const core = () => ({ url: `${API}/tv/136315?append_to_response=aggregate_credits&language=en-US`, body: fixture('tmdb', 'tv-136315-en.json') })
  const seasonsStep = (): ReplayStep => ({
    url: /\/tv\/136315\?append_to_response=season%2F1%2Cseason%2F2%2Cseason%2F3%2Cseason%2F4%2Cseason%2F5&language=en-US$/,
    body: fixture('tmdb', 'tv-136315-seasons.json')
  })

  describe('showDetails', () => {
    it('gives seasons with episodes and air dates', async () => {
      const { service, script } = setup({ steps: [core(), seasonsStep()] })
      const d = await service.showDetails(136315)
      script.assertDone()
      expect(d).toMatchObject({
        tmdbId: 136315,
        title: 'The Bear',
        year: '2022',
        status: 'Ended',
        network: 'Hulu',
        seasonCount: 5,
        episodeCount: 46,
        createdBy: [{ id: 1057655, name: 'Christopher Storer', role: '', photoUrl: null }],
        mark: 'none'
      })
      expect(d.seasons.map((s) => [s.number, s.episodeCount, s.airedCount])).toEqual([
        [1, 8, 8],
        [2, 10, 10],
        [3, 10, 10],
        [4, 10, 10],
        [5, 8, 8]
      ])
      expect(d.seasons[0]).toMatchObject({ name: 'Season 1', year: '2022', posterUrl: 'babi-img://tmdb/w342/i6sJI3O1874FBdDtM0jn6fpPE0x.jpg' })
      expect(d.seasons[0]!.episodes[0]).toMatchObject({ season: 1, number: 1, title: 'System', airDate: '2022-06-23', aired: true, runtimeMin: json<Record<string, RawSeason>>('tv-136315-seasons.json')['season/1']!.episodes![0]!.runtime, mark: 'none' })
      expect(d.seasons[0]!.episodes[0]!.stillUrl).toMatch(/^babi-img:\/\/tmdb\/w300\/.+\.jpg$/)
      expect(d.cast[0]).toMatchObject({ name: 'Jeremy Allen White', role: "Carmen 'Carmy' Berzatto" })
    })

    it('uses the median episode length when TMDB gives no run time', async () => {
      const { service } = setup({ steps: [core(), seasonsStep()] })
      expect((await service.showDetails(136315)).runtimeMin).toBe(33)
    })

    it("prefers TMDB's own episode run time", async () => {
      const raw = json<RawShow>('tv-136315-en.json')
      raw.episode_run_time = [45]
      const { service } = setup({ steps: [{ ...core(), body: raw }, seasonsStep()] })
      expect((await service.showDetails(136315)).runtimeMin).toBe(45)
    })

    it('has no run time when nothing says', async () => {
      const raw = json<RawShow>('tv-136315-en.json')
      raw.seasons = raw.seasons!.slice(0, 1)
      const seasons = json<Record<string, RawSeason>>('tv-136315-seasons.json')
      for (const e of seasons['season/1']!.episodes!) e.runtime = null
      const { service } = setup({ steps: [{ ...core(), body: raw }, { url: /season%2F1&/, body: seasons }] })
      expect((await service.showDetails(136315)).runtimeMin).toBeNull()
    })

    it('leaves out specials (season 0) and fetches only regular seasons', async () => {
      const raw = json<RawShow>('tv-136315-en.json')
      raw.seasons!.unshift({ season_number: 0, name: 'Specials', episode_count: 3, air_date: '2022-01-01', poster_path: null })
      const { service, script } = setup({ steps: [{ ...core(), body: raw }, seasonsStep()] })
      const d = await service.showDetails(136315)
      script.assertDone()
      expect(d.seasons.map((s) => s.number)).toEqual([1, 2, 3, 4, 5])
      expect(d.seasonCount).toBe(5)
    })

    it('fetches more than 20 seasons in several rounds', async () => {
      const raw = json<RawShow>('tv-136315-en.json')
      raw.seasons = Array.from({ length: 25 }, (_, i) => ({ season_number: i + 1, name: `S${i + 1}`, episode_count: 1 }))
      const { service, script } = setup({
        steps: [
          { ...core(), body: raw },
          { url: /season%2F1%2C.*season%2F20&/, body: {} },
          { url: /season%2F21%2C.*season%2F25&/, body: {} }
        ]
      })
      const d = await service.showDetails(136315)
      script.assertDone()
      expect(d.seasons).toHaveLength(25)
      expect(d.seasons[24]!.episodes).toEqual([])
    })

    it('counts only aired episodes, so a Downloaded show turns Partly when more episodes air', async () => {
      const seasons = json<Record<string, RawSeason>>('tv-136315-seasons.json')
      // Season 5 is still airing: its last three episodes have not come out yet.
      seasons['season/5']!.episodes!.slice(5).forEach((e, i) => (e.air_date = `2026-11-0${i + 1}`))
      const { service, markEpisode, state } = setup({ steps: [core(), { ...seasonsStep(), body: seasons }, core(), { ...seasonsStep(), body: seasons }] })
      for (const [s, n] of [
        [1, 8],
        [2, 10],
        [3, 10],
        [4, 10],
        [5, 5]
      ] as const)
        for (let e = 1; e <= n; e++) markEpisode(136315, s, e)
      const d = await service.showDetails(136315)
      expect(d.seasons[4]).toMatchObject({ episodeCount: 8, airedCount: 5, mark: 'downloaded' })
      expect(d.seasons[4]!.episodes[7]).toMatchObject({ aired: false, airDate: '2026-11-03', mark: 'none' })
      expect(d.mark).toBe('downloaded')
      // The rest of season 5 airs: the same record now covers only part of what exists.
      state.clock = new Date('2026-11-04T12:00:00')
      const later = await service.showDetails(136315)
      expect(later.seasons[4]).toMatchObject({ airedCount: 8, mark: 'partly' })
      expect(later.seasons[3]!.mark).toBe('downloaded')
      expect(later.mark).toBe('partly')
    })

    it('marks seasons and the show: partly when only some aired episodes are marked', async () => {
      const { service, markEpisode } = setup({ steps: [core(), seasonsStep()] })
      for (let e = 1; e <= 8; e++) markEpisode(136315, 1, e)
      markEpisode(136315, 2, 1)
      markEpisode(136315, 2, 1) // twice: still one episode
      markEpisode(136315, 3, 99) // an episode TMDB does not list changes nothing
      markEpisode(136315, 0, 1) // specials never count
      const d = await service.showDetails(136315)
      expect(d.seasons.map((s) => s.mark)).toEqual(['downloaded', 'partly', 'none', 'none', 'none'])
      expect(d.seasons[0]!.episodes.every((e) => e.mark === 'downloaded')).toBe(true)
      expect(d.seasons[1]!.episodes.map((e) => e.mark).slice(0, 2)).toEqual(['downloaded', 'none'])
      expect(d.mark).toBe('partly')
    })

    it('never marks a season that has no aired episodes', async () => {
      const seasons = json<Record<string, RawSeason>>('tv-136315-seasons.json')
      for (const e of seasons['season/5']!.episodes!) e.air_date = null
      const { service, markEpisode } = setup({ steps: [core(), { ...seasonsStep(), body: seasons }] })
      markEpisode(136315, 5, 1)
      const d = await service.showDetails(136315)
      expect(d.seasons[4]).toMatchObject({ airedCount: 0, mark: 'none' })
      expect(d.seasons[4]!.episodes[0]).toMatchObject({ airDate: null, aired: false })
      expect(d.mark).toBe('none')
    })

    it('says status in French when the app is French', async () => {
      const { service } = setup({
        language: 'fr',
        steps: [{ url: /tv\/136315.*language=fr-FR/, body: fixture('tmdb', 'tv-136315-en.json') }, { url: /season.*fr-FR/, body: fixture('tmdb', 'tv-136315-seasons.json') }]
      })
      expect((await service.showDetails(136315)).status).toBe('Terminée')
    })

    it.each([
      ['de', 'de-DE', 'Beendet'],
      ['nl', 'nl-NL', 'Afgelopen']
    ] as const)('says status in %s when the app is in %s', async (language, locale, word) => {
      const { service } = setup({
        language,
        steps: [
          { url: new RegExp(`tv/136315.*language=${locale}`), body: fixture('tmdb', 'tv-136315-en.json') },
          { url: new RegExp(`season.*${locale}`), body: fixture('tmdb', 'tv-136315-seasons.json') }
        ]
      })
      expect((await service.showDetails(136315)).status).toBe(word)
    })

    it('borrows the English summary when the translation is empty', async () => {
      const fr = json<RawShow>('tv-136315-en.json')
      fr.overview = ''
      const { service } = setup({
        language: 'fr',
        steps: [
          { url: /tv\/136315\?append_to_response=aggregate_credits&language=fr-FR/, body: fr },
          { url: /season.*fr-FR/, body: fixture('tmdb', 'tv-136315-seasons.json') },
          { url: /tv\/136315\?append_to_response=aggregate_credits&language=en-US/, body: fixture('tmdb', 'tv-136315-en.json') }
        ]
      })
      expect((await service.showDetails(136315)).overview).toBe(json<RawShow>('tv-136315-en.json').overview)
    })
  })

  describe('searchShows', () => {
    // "the bear" holds a short word: TMDB is asked again for "bear", which here adds nothing.
    const search = (): ReplayStep[] => [
      { url: `${API}/search/tv?query=the+bear&include_adult=false&language=en-US`, body: fixture('tmdb', 'search-tv-the-bear.json') },
      { url: `${API}/search/tv?query=bear&include_adult=false&language=en-US`, body: { page: 1, results: [] } }
    ]
    const mashaCore = { id: 46080, name: 'Masha and the Bear', first_air_date: '2009-01-07', status: 'Returning Series', networks: [], seasons: [{ season_number: 1, episode_count: 26 }, { season_number: 2, episode_count: 20 }] }

    it('gives show cards with seasons, episodes, network and status', async () => {
      const { service, script } = setup({ steps: [...search(), core(), { url: /tv\/46080/, body: mashaCore }] })
      const hits = await service.searchShows('the bear')
      script.assertDone()
      expect(hits[0]).toMatchObject({
        tmdbId: 136315,
        title: 'The Bear',
        year: '2022',
        posterUrl: 'babi-img://tmdb/w342/eKfVzzEazSIjJMrw9ADa2x8ksLz.jpg',
        status: 'Ended',
        network: 'Hulu',
        seasonCount: 5,
        episodeCount: 46,
        mark: 'none'
      })
      expect(hits[0]!.rating).toBeGreaterThan(7)
      expect(hits[1]).toMatchObject({ tmdbId: 46080, network: '', seasonCount: 2, episodeCount: 46, status: 'Returning Series' })
    })

    it('still gives a card when a show page cannot be fetched', async () => {
      const { service } = setup({ steps: [...search(), { url: /tv\/136315/, status: 404 }, { url: /tv\/46080/, body: mashaCore }] })
      const hits = await service.searchShows('the bear')
      expect(hits[0]).toMatchObject({ tmdbId: 136315, title: 'The Bear', year: '2022', seasonCount: 0, network: '', status: '' })
      expect(hits[1]!.seasonCount).toBe(2)
    })

    it('marks a card from the record, comparing against aired episodes', async () => {
      const { service, markEpisode, script } = setup({ steps: [...search(), core(), seasonsStep(), { url: /tv\/46080/, body: mashaCore }] })
      markEpisode(136315, 1, 1)
      const hits = await service.searchShows('the bear')
      script.assertDone()
      expect(hits.map((h) => h.mark)).toEqual(['partly', 'none'])
    })

    it('ranks a show found only without the short words with the rest', async () => {
      const fooled = { id: 1, name: 'Pride and Prejudice and Zombies', original_name: 'Pride and Prejudice and Zombies', vote_count: 3 }
      const wanted = { id: 2, name: 'Pride & Prejudice', original_name: 'Pride & Prejudice', vote_count: 900 }
      const { service, script } = setup({
        steps: [
          { url: `${API}/search/tv?query=pride+and+prejudice&include_adult=false&language=en-US`, body: { page: 1, results: [fooled] } },
          { url: `${API}/search/tv?query=pride+prejudice&include_adult=false&language=en-US`, body: { page: 1, results: [wanted, fooled] } },
          { url: /tv\/2\?/, body: { ...wanted, seasons: [] } },
          { url: /tv\/1\?/, body: { ...fooled, seasons: [] } }
        ]
      })
      const hits = await service.searchShows('pride and prejudice')
      script.assertDone()
      expect(hits.map((h) => h.tmdbId)).toEqual([2, 1])
    })

    it('answers nothing for a blank query', async () => {
      const { service, script } = setup()
      expect(await service.searchShows('')).toEqual([])
      expect(script.requests).toHaveLength(0)
    })
  })
})

describe('externalIds', () => {
  it('gives the IMDb id and every title of a movie: app language, original, English', async () => {
    const { service, script } = setup({
      language: 'fr',
      steps: [
        { url: `${API}/movie/693134?append_to_response=external_ids%2Crelease_dates%2Calternative_titles&language=en-US`, body: fixture('tmdb', 'movie-693134-external.json') },
        { url: `${API}/movie/693134?append_to_response=credits&language=fr-FR`, body: fixture('tmdb', 'movie-693134-fr.json') }
      ]
    })
    expect(await service.externalIds('movie', 693134)).toEqual({
      imdbId: 'tt15239678',
      tvdbId: null,
      titles: ['Dune : Deuxième partie', 'Dune: Part Two'],
      otherTitles: [],
      releaseYears: []
    })
    script.assertDone()
  })

  it('gives IMDb and TVDB ids and the names of a show', async () => {
    const { service } = setup({
      steps: [
        { url: `${API}/tv/136315?append_to_response=external_ids%2Calternative_titles&language=en-US`, body: fixture('tmdb', 'tv-136315-external.json') },
        { url: `${API}/tv/136315?append_to_response=aggregate_credits&language=en-US`, body: fixture('tmdb', 'tv-136315-en.json') }
      ]
    })
    expect(await service.externalIds('show', 136315)).toEqual({ imdbId: 'tt14452776', tvdbId: 403294, titles: ['The Bear'], otherTitles: [], releaseYears: [] })
  })

  it('answers nulls for what TMDB lacks, and still gives the original title when the app-language one is out of reach', async () => {
    const { service } = setup({
      steps: [
        { url: /movie\/5\?append_to_response=external_ids/, body: { id: 5, external_ids: {}, original_title: 'Rien' } },
        { url: /movie\/5\?append_to_response=credits/, status: 404, body: { status_code: 34 } }
      ]
    })
    expect(await service.externalIds('movie', 5)).toEqual({ imdbId: null, tvdbId: null, titles: ['Rien'], otherTitles: [], releaseYears: [] })
  })

  it('gives the other names TMDB lists, once each and without the main ones; a movie lists them under titles, a show under results', async () => {
    const listed = [{ title: 'Dragon Ball Z: Bojack Unbound' }, { title: 'Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu' }, { title: ' Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu ' }, { title: '' }, {}]
    const { service } = setup({
      steps: [
        { url: /movie\/39105\?append_to_response=external_ids/, body: { id: 39105, title: 'Dragon Ball Z: Bojack Unbound', alternative_titles: { titles: listed } } },
        { url: /movie\/39105\?append_to_response=credits/, body: { id: 39105, title: 'Dragon Ball Z: Bojack Unbound' } },
        { url: /tv\/7\?append_to_response=external_ids/, body: { id: 7, name: 'Kimetsu no Yaiba', alternative_titles: { results: [{ title: 'Demon Slayer' }] } } },
        { url: /tv\/7\?append_to_response=aggregate_credits/, body: { id: 7, name: 'Kimetsu no Yaiba' } }
      ]
    })
    expect((await service.externalIds('movie', 39105)).otherTitles).toEqual(['Dragon Ball Z: Ginga Giri-Giri!! Butchigiri no Sugoi Yatsu'])
    expect((await service.externalIds('show', 7)).otherTitles).toEqual(['Demon Slayer'])
  })

  it('gives every year a movie came out somewhere: premiere, cinema or digital, any country; not home video or TV', async () => {
    // Plan 9 from Outer Space as TMDB has it (checked 2026-10-26), plus a digital and a TV release.
    const at = (type: number, date: string) => ({ type, release_date: `${date}T00:00:00.000Z` })
    const { service } = setup({
      steps: [
        {
          url: /movie\/10513\?append_to_response=external_ids%2Crelease_dates%2Calternative_titles/,
          body: {
            id: 10513,
            title: 'Plan 9 from Outer Space',
            release_date: '1957-03-15',
            external_ids: { imdb_id: 'tt0052077' },
            release_dates: {
              results: [
                { iso_3166_1: 'FR', release_dates: [at(3, '1958-09-06')] },
                { iso_3166_1: 'US', release_dates: [at(3, '1959-07-22'), at(3, '2006-03-11'), at(3, '1957-03-15'), at(5, '1958-01-20')] },
                { iso_3166_1: 'DE', release_dates: [at(4, '2012-05-04'), at(6, '1975-01-01')] }
              ]
            }
          }
        },
        { url: /movie\/10513\?append_to_response=credits/, body: { id: 10513, title: 'Plan 9 from Outer Space' } }
      ]
    })
    expect((await service.externalIds('movie', 10513)).releaseYears).toEqual([1957, 1958, 1959, 2006, 2012])
  })
})

describe('namesakeYears', () => {
  const details = { url: /movie\/438631\?append_to_response=external_ids%2Crelease_dates%2Calternative_titles&language=en-US/, body: { id: 438631, title: 'Dune', original_title: 'Dune', release_date: '2021-09-15' } }

  it('gives the years of other films of the same title, from one search', async () => {
    const hits: RawMovieResult[] = [
      { id: 438631, title: 'Dune', original_title: 'Dune', release_date: '2021-09-15' },
      { id: 841, title: 'Dune', original_title: 'Dune', release_date: '1984-12-14' },
      { id: 693134, title: 'Dune: Part Two', original_title: 'Dune: Part Two', release_date: '2024-02-27' },
      { id: 172533, title: "Jodorowsky's Dune", original_title: "Jodorowsky's Dune", release_date: '2013-05-20' },
      { id: 5, title: 'DUNE!', release_date: '' }
    ]
    const { service, script } = setup({ steps: [details, { url: /search\/movie\?.*query=Dune/, body: { page: 1, results: hits } }] })
    expect(await service.namesakeYears(438631)).toEqual([1984])
    script.assertDone()
  })

  it('answers none when TMDB cannot be reached', async () => {
    const { service } = setup({ steps: [details, { url: /search\/movie/, status: 404, body: { status_code: 34 } }] })
    expect(await service.namesakeYears(438631)).toEqual([])
  })
})

describe('asianSeries', () => {
  it('gives the local and the original name of Japanese, Korean and Chinese series only', async () => {
    const results = [
      { id: 1, name: "L'Attaque des Titans", original_name: '進撃の巨人', original_language: 'ja' },
      { id: 2, name: 'Titans', original_name: 'Titans', original_language: 'en' }
    ]
    const { service } = setup({ steps: [{ url: /search\/tv\?/, body: { page: 1, results } }] })
    expect(await service.asianSeries('進撃の巨人')).toEqual([{ name: "L'Attaque des Titans", original: '進撃の巨人' }])
  })
})

describe('titles and posters (SPEC "Titles and posters")', () => {
  const lotr = (over: Partial<RawMovieResult> = {}): RawMovieResult => ({
    id: 122,
    title: 'Le Seigneur des anneaux : Le Retour du roi',
    original_title: 'The Lord of the Rings: The Return of the King',
    original_language: 'en',
    poster_path: '/fr-poster.jpg',
    release_date: '2003-12-01',
    vote_count: 25000,
    vote_average: 8.5,
    genre_ids: [],
    ...over
  })
  const search = (results: RawMovieResult[], language = 'fr-FR'): ReplayStep[] => [
    { url: new RegExp(`search/movie.*language=${language}`), body: { page: 1, results } },
    { url: /genre\/movie\/list/, body: fixture('tmdb', 'genres-movie.json') }
  ]
  const images = (language: string, id = 122): ReplayStep => ({
    url: `${API}/movie/${id}/images?include_image_language=en%2Cnull&language=${language}`,
    body: {
      posters: [
        { file_path: '/en-few.jpg', iso_639_1: 'en', vote_count: 3, vote_average: 5 },
        { file_path: '/en-best.jpg', iso_639_1: 'en', vote_count: 40, vote_average: 5.5 },
        { file_path: '/none.jpg', iso_639_1: null, vote_count: 90, vote_average: 5 }
      ]
    }
  })

  it('shows the original title at once and names the language whose poster fills in later, with no picture list asked', async () => {
    const { service, script } = setup({ language: 'fr', steps: search([lotr()]) })
    const [hit] = await service.searchMovies('seigneur')
    script.assertDone() // the search answered without waiting for any /images list
    expect(hit).toMatchObject({ title: 'The Lord of the Rings: The Return of the King', posterUrl: 'babi-img://tmdb/w342/fr-poster.jpg', posterLanguage: 'en' })
  })

  it('gives the most voted original-language poster when the screen asks for it', async () => {
    const { service, script } = setup({ language: 'fr', steps: [images('fr-FR')] })
    expect(await service.originalPoster('movie', 122, 'en')).toBe('babi-img://tmdb/w342/en-best.jpg')
    script.assertDone()
  })

  it('asks for a show poster under /tv', async () => {
    const { service, script } = setup({
      steps: [{ url: `${API}/tv/1399/images?include_image_language=en%2Cnull&language=en-US`, body: { posters: [{ file_path: '/got-en.jpg', iso_639_1: 'en', vote_count: 4 }] } }]
    })
    expect(await service.originalPoster('show', 1399, 'en')).toBe('babi-img://tmdb/w342/got-en.jpg')
    script.assertDone()
  })

  it('shows the app-language title and poster when everything should be in the app language', async () => {
    const { service, script } = setup({ language: 'fr', originalTitles: false, steps: search([lotr()]) })
    const [hit] = await service.searchMovies('seigneur')
    script.assertDone()
    expect(hit).toMatchObject({ title: 'Le Seigneur des anneaux : Le Retour du roi', posterUrl: 'babi-img://tmdb/w342/fr-poster.jpg', posterLanguage: null })
  })

  it('shows an English user the original French title of a French film, its French poster to follow', async () => {
    const amelie = lotr({ id: 194, title: 'Amélie', original_title: "Le Fabuleux Destin d'Amélie Poulain", original_language: 'fr' })
    const { service, script } = setup({
      steps: [
        ...search([amelie], 'en-US'),
        { url: `${API}/movie/194/images?include_image_language=fr%2Cnull&language=en-US`, body: { posters: [{ file_path: '/fr-amelie.jpg', iso_639_1: 'fr', vote_count: 9 }] } }
      ]
    })
    expect(await service.searchMovies('amelie')).toMatchObject([{ title: "Le Fabuleux Destin d'Amélie Poulain", posterUrl: 'babi-img://tmdb/w342/fr-poster.jpg', posterLanguage: 'fr' }])
    expect(await service.originalPoster('movie', 194, 'fr')).toBe('babi-img://tmdb/w342/fr-amelie.jpg')
    script.assertDone()
  })

  it('falls back to the app language when the original title is not in Latin letters, poster included', async () => {
    const chihiro = lotr({ id: 129, title: 'Spirited Away', original_title: '千と千尋の神隠し', original_language: 'ja' })
    const { service, script } = setup({ steps: search([chihiro], 'en-US') })
    expect(await service.searchMovies('spirited')).toMatchObject([{ title: 'Spirited Away', posterUrl: 'babi-img://tmdb/w342/fr-poster.jpg', posterLanguage: null }])
    script.assertDone() // no image list was asked for
  })

  it('names no poster language when the film is in the app language already', async () => {
    const { service, script } = setup({ steps: search([lotr({ original_language: 'en' })], 'en-US') })
    expect(await service.searchMovies('lord')).toMatchObject([{ title: 'The Lord of the Rings: The Return of the King', posterUrl: 'babi-img://tmdb/w342/fr-poster.jpg', posterLanguage: null }])
    script.assertDone()
  })

  it('answers no poster when the picture list cannot be had, so the screen keeps the one it shows', async () => {
    const { service } = setup({ language: 'fr', steps: [{ url: /images/, status: 404, body: { status_code: 34 } }] })
    expect(await service.originalPoster('movie', 122, 'en')).toBeNull()
  })

  it('uses the same title and poster language on the details page, without waiting for the picture list', async () => {
    const fr = json<RawMovie>('movie-693134-fr.json')
    fr.belongs_to_collection = null
    const { service, script } = setup({
      language: 'fr',
      steps: [{ url: `${API}/movie/693134?append_to_response=credits&language=fr-FR`, body: fr }]
    })
    const d = await service.movieDetails(693134)
    script.assertDone()
    expect(d).toMatchObject({ title: 'Dune: Part Two', posterLanguage: 'en' })
    expect(d.overview).toBe(fr.overview) // the description stays in the app language
    expect(d.genres).toEqual((fr.genres ?? []).map((g) => ({ id: g.id, name: g.name })))
  })

  it('ranks "spiderman": exact names first, then the well-known films; fewer votes sink', async () => {
    const hit = (id: number, title: string, votes: number, original = title) => lotr({ id, title, original_title: original, original_language: 'en', vote_count: votes })
    const { service } = setup({
      steps: search(
        [
          hit(1, 'Spiderman', 0),
          hit(2, 'Neukölln Spiderman', 3),
          hit(3, 'Spider-Man', 19000),
          hit(4, 'Spider-Man: Homecoming', 20000),
          hit(5, 'The Amazing Spider-Man', 15000)
        ],
        'en-US'
      )
    })
    const hits = await service.searchMovies('spiderman')
    expect(hits.map((h) => h.tmdbId)).toEqual([3, 1, 4, 5, 2])
  })

  it('shows a show with a non-Latin original name under its app-language name', async () => {
    const { service } = setup({
      steps: [
        { url: /search\/tv/, body: fixture('tmdb', 'search-tv-the-bear.json') },
        { url: /genre\/tv\/list/, body: { genres: [] } }
      ]
    })
    const hits = await service.searchShows('bear')
    expect(hits.map((h) => h.title)).toEqual(expect.arrayContaining(['The Bear', 'Masha and the Bear']))
  })
})

describe('personCredits', () => {
  const CREDITS = `${API}/person/1190668/combined_credits?language=en-US`
  const credits = () => json<RawCombinedCredits>('person-1190668-credits.json')
  const genres = { url: `${API}/genre/movie/list?language=en-US`, body: fixture('tmdb', 'genres-movie.json') }

  it('lists every part once, movies and shows apart, most popular first, appearances as themselves left out', async () => {
    const { service, script, markMovie } = setup({ steps: [{ url: CREDITS, body: credits() }, genres] })
    markMovie(438631)
    const page = await service.personCredits(1190668)
    script.assertDone()
    expect(page.movies.map((m) => m.title)).toEqual([
      'Dune: Part Three',
      'Interstellar',
      'Dune: Part Two',
      'Dune',
      'Marty Supreme',
      'Little Women',
      'Wonka',
      'High Side'
    ])
    // Saturday Night Live three times as "Self", The Tonight Show as a guest: none of them a part.
    expect(page.shows.map((s) => s.title)).toEqual(['Law & Order', 'Homeland', 'We Are Who We Are'])
    expect(page.movies[0]).toMatchObject({ tmdbId: 1170608, notOut: true, genres: ['Science Fiction', 'Adventure'] })
    expect(page.movies.find((m) => m.tmdbId === 438631)?.mark).toBe('downloaded')
    expect(page.shows[0]).toMatchObject({ tmdbId: 549, year: '1990', seasonCount: 0, network: '', mark: 'none' })
    expect(page.shows[0]!.posterUrl).toMatch(/^babi-img:\/\/tmdb\/w342\//)
  })

  it('dedupes a title they both played in and directed; producing alone does not count', async () => {
    const raw = credits()
    const marty = raw.cast!.find((c) => c.id === 1317288)!
    raw.cast!.push({ ...marty, character: 'Narrator' })
    raw.crew!.push({ ...marty, character: undefined, job: 'Director', department: 'Directing' } as RawCredit)
    const { service } = setup({ steps: [{ url: CREDITS, body: raw }, genres] })
    const page = await service.personCredits(1190668)
    expect(page.movies.filter((m) => m.tmdbId === 1317288)).toHaveLength(1)
    // Bones and All is in the record only as "Producer".
    expect(page.movies.some((m) => m.tmdbId === 791177)).toBe(false)
  })

  it('a director is listed by what they directed or wrote; ties in popularity go newest first', async () => {
    const line = (id: number, title: string, date: string, job: string): RawCredit => ({
      id,
      title,
      original_title: title,
      original_language: 'en',
      media_type: 'movie',
      release_date: date,
      popularity: 5,
      job
    })
    const raw: RawCombinedCredits = {
      cast: [],
      crew: [line(1, 'Old', '2010-01-01', 'Director'), line(2, 'New', '2023-05-05', 'Screenplay'), line(3, 'Made', '2020-01-01', 'Executive Producer')]
    }
    const { service } = setup({ steps: [{ url: /combined_credits/, body: raw }, genres] })
    expect((await service.personCredits(7)).movies.map((m) => m.title)).toEqual(['New', 'Old'])
  })

  it('keeps a long career to the first 40 movies, and asks no genre list for someone with no movie', async () => {
    const many: RawCombinedCredits = {
      cast: Array.from({ length: 55 }, (_, i) => ({ id: i + 1, title: `M${i + 1}`, original_language: 'en', media_type: 'movie', popularity: 100 - i, character: 'X' }))
    }
    const first = setup({ steps: [{ url: /combined_credits/, body: many }, genres] })
    const page = await first.service.personCredits(1)
    expect(page.movies).toHaveLength(40)
    expect(page.movies[0]!.title).toBe('M1')

    const onlyTv = setup({ steps: [{ url: /combined_credits/, body: { cast: [], crew: [] } }] })
    expect(await onlyTv.service.personCredits(2)).toEqual({ movies: [], shows: [] })
    onlyTv.script.assertDone()
  })

  it('asks in the app language and remembers the answer', async () => {
    const { service, script } = setup({
      language: 'fr',
      originalTitles: false,
      steps: [
        { url: `${API}/person/1190668/combined_credits?language=fr-FR`, body: credits() },
        { url: `${API}/genre/movie/list?language=fr-FR`, body: fixture('tmdb', 'genres-movie.json') }
      ]
    })
    await service.personCredits(1190668)
    await service.personCredits(1190668)
    script.assertDone()
    expect(script.requests).toHaveLength(2)
  })
})

describe('moviesByGenre / showsByGenre', () => {
  it('lists the most popular movies of the genre as ordinary cards', async () => {
    const { service, script } = setup({
      steps: [
        { url: `${API}/discover/movie?with_genres=878&sort_by=popularity.desc&include_adult=false&language=en-US`, body: fixture('tmdb', 'discover-movie-878.json') },
        { url: `${API}/genre/movie/list?language=en-US`, body: fixture('tmdb', 'genres-movie.json') }
      ]
    })
    const hits = await service.moviesByGenre(878)
    script.assertDone()
    expect(hits.map((h) => h.title)).toEqual(['Spider-Man: Brand New Day', 'Project Hail Mary', 'Avengers: Doomsday', 'Hope'])
    expect(hits[0]).toMatchObject({ tmdbId: 969681, year: '2026', notOut: false, mark: 'none' })
    expect(hits[0]!.genres).toContain('Science Fiction')
    expect(hits[2]).toMatchObject({ releaseDate: '2026-12-16', notOut: true })
  })

  it('lists shows of a TV genre without talk shows, news or reality, and without a page per show', async () => {
    const { service, script } = setup({
      steps: [
        {
          url: `${API}/discover/tv?with_genres=18&without_genres=10763%2C10764%2C10767&sort_by=popularity.desc&include_adult=false&include_null_first_air_dates=false&language=en-US`,
          body: fixture('tmdb', 'search-tv-the-bear.json')
        }
      ]
    })
    const hits = await service.showsByGenre(18)
    script.assertDone()
    expect(hits[0]).toMatchObject({ tmdbId: 136315, title: 'The Bear', seasonCount: 0, mark: 'none' })
  })

  it('a Talk genre page is allowed its talk shows', async () => {
    const { service, script } = setup({
      steps: [{ url: /discover\/tv\?with_genres=10767&without_genres=10763%2C10764&/, body: { results: [] } }]
    })
    expect(await service.showsByGenre(10767)).toEqual([])
    script.assertDone()
  })
})

describe('recommended', () => {
  const movie = (id: number, title = `M${id}`) => ({ id, title, release_date: '2020-01-01', genre_ids: [878], vote_average: 7, vote_count: 10 })
  const show = (id: number, name = `S${id}`) => ({ id, name, first_air_date: '2020-01-01', vote_average: 7, vote_count: 10 })
  const genres = { url: `${API}/genre/movie/list?language=en-US`, body: fixture('tmdb', 'genres-movie.json') }

  it('asks TMDB once per latest movie, newest first, and drops the seeds and anything downloaded', async () => {
    const { service, script, markMovie } = setup({
      steps: [
        { url: `${API}/movie/20/recommendations?page=1&language=en-US`, body: { results: [movie(30), movie(10), movie(31)] } },
        { url: `${API}/movie/10/recommendations?page=1&language=en-US`, body: { results: [movie(31), movie(40), movie(20), movie(99)] } },
        genres
      ]
    })
    markMovie(10)
    markMovie(10)
    markMovie(20)
    const got = await service.recommendedMovies()
    script.assertDone()
    expect(got.basis).toBe('history')
    expect(got.items.map((m) => m.tmdbId)).toEqual([31, 30, 40, 99])
    expect(got.items[0]).toMatchObject({ title: 'M31', genres: ['Science Fiction'], mark: 'none' })
  })

  it('leaves out a title downloaded before the latest 8', async () => {
    const steps: ReplayStep[] = []
    for (let id = 9; id >= 2; id--) steps.push({ url: `${API}/movie/${id}/recommendations?page=1&language=en-US`, body: { results: id === 9 ? [movie(1), movie(50)] : [] } })
    const { service, script, markMovie } = setup({ steps: [...steps, genres] })
    for (let id = 1; id <= 9; id++) markMovie(id)
    const got = await service.recommendedMovies()
    script.assertDone()
    expect(got.items.map((m) => m.tmdbId)).toEqual([50])
  })

  it('asks about at most the 8 latest movies', async () => {
    const steps: ReplayStep[] = []
    for (let id = 12; id >= 5; id--) steps.push({ url: `${API}/movie/${id}/recommendations?page=1&language=en-US`, body: { results: [movie(100 + id)] } })
    const { service, script, markMovie } = setup({ steps: [...steps, genres] })
    for (let id = 1; id <= 12; id++) markMovie(id)
    const got = await service.recommendedMovies()
    script.assertDone()
    expect(got.items.map((m) => m.tmdbId)).toEqual([112, 111, 110, 109, 108, 107, 106, 105])
  })

  it('shows this week\'s trending movies when none was downloaded', async () => {
    const { service, script } = setup({ steps: [{ url: `${API}/trending/movie/week?language=en-US`, body: { results: [movie(1), movie(2)] } }, genres] })
    const got = await service.recommendedMovies()
    script.assertDone()
    expect(got).toMatchObject({ basis: 'popular', items: [{ tmdbId: 1 }, { tmdbId: 2 }] })
  })

  it('skips a seed TMDB cannot answer, and falls back to trending when nothing is left to show', async () => {
    const { service, script, markMovie } = setup({
      steps: [
        { url: `${API}/movie/2/recommendations?page=1&language=en-US`, status: 404, body: { status_message: 'not found' } },
        { url: `${API}/movie/1/recommendations?page=1&language=en-US`, body: { results: [movie(2)] } },
        { url: `${API}/trending/movie/week?language=en-US`, body: { results: [movie(7)] } },
        genres
      ]
    })
    markMovie(1)
    markMovie(2)
    const got = await service.recommendedMovies()
    script.assertDone()
    expect(got).toMatchObject({ basis: 'popular', items: [{ tmdbId: 7 }] })
  })

  it('says why when TMDB answers no seed at all', async () => {
    const { service, markMovie } = setup({ steps: [{ url: `${API}/movie/1/recommendations?page=1&language=en-US`, fail: new Error('down') }] })
    markMovie(1)
    await expect(service.recommendedMovies()).rejects.toBeInstanceOf(AppError)
  })

  it('picks shows like the ones with downloaded episodes, each show once as a seed', async () => {
    const { service, script, markEpisode } = setup({
      steps: [
        { url: `${API}/tv/5/recommendations?page=1&language=en-US`, body: { results: [show(50, 'Pick'), show(6)] } },
        { url: `${API}/tv/6/recommendations?page=1&language=en-US`, body: { results: [show(50, 'Pick'), show(51)] } }
      ]
    })
    markEpisode(6, 1, 1)
    markEpisode(5, 1, 1)
    markEpisode(5, 1, 2)
    const got = await service.recommendedShows()
    script.assertDone()
    expect(got.basis).toBe('history')
    expect(got.items.map((s) => [s.tmdbId, s.title])).toEqual([
      [50, 'Pick'],
      [51, 'S51']
    ])
  })

  it('shows this week\'s trending shows when no episode was downloaded', async () => {
    const { service, script } = setup({ steps: [{ url: `${API}/trending/tv/week?language=en-US`, body: { results: [show(3)] } }] })
    const got = await service.recommendedShows()
    script.assertDone()
    expect(got).toMatchObject({ basis: 'popular', items: [{ tmdbId: 3 }] })
  })
})
