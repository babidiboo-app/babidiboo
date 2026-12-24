import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AlbumAlternative, AlbumAlternatives } from '@shared/types'
import type { ReleaseTracklist } from '../music-catalog'
import { albumView, makeHarness, raw, track, type Harness } from '@test/helpers/grab-fakes'
import { ALTERNATIVES_CHECKED, ALTERNATIVES_SHOWN, findAvailable, scoreAlternatives, type AlternativeCandidate, type AvailabilityChecks } from './alternatives'

const tracksOf = (...titles: string[]) => titles.map((t, i) => track(i + 1, t))

/** "Live On": six songs, as the compilations of the same artist hold some of them. */
const liveOn = albumView('alb-live', 'Live On', tracksOf('Georgy Girl', 'I’ll Never Find Another You', 'The Carnival Is Over', 'Morningtown Ride', 'A World of Our Own', 'Island of Dreams'), 'The Seekers')

let n = 0
function release(albumId: string, tracks: string[], over: Partial<ReleaseTracklist> = {}): ReleaseTracklist {
  return { releaseId: `rel-${++n}`, albumId, albumTitle: albumId, year: '1990', date: '1990-01-01', tracks, ...over }
}

describe('scoreAlternatives', () => {
  it('counts a song as shared across punctuation, a remaster and a small typo, and lists the wanted spelling', () => {
    const [best] = scoreAlternatives(liveOn, [
      release('best-of', ['Georgy Girl (Remastered 2009)', "I'll Never Find Another You", 'The Carnival is Over', 'Morningtwn Ride', 'Some Other Song'])
    ])
    expect(best).toMatchObject({ albumId: 'best-of', shared: ['Georgy Girl', 'I’ll Never Find Another You', 'The Carnival Is Over', 'Morningtown Ride'], wantedCount: 6, extraCount: 1 })
  })

  it('takes a live or remixed take as another song, as the artist page does', () => {
    const [c] = scoreAlternatives(liveOn, [release('live', ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride', 'The Carnival Is Over (Live)', 'A World of Our Own - Remix'])])
    expect(c).toMatchObject({ shared: ['Georgy Girl', 'Morningtown Ride', 'Island of Dreams'], extraCount: 2 })
  })

  it('leaves out albums holding under half the songs, or fewer than two', () => {
    const two = albumView('alb-two', 'Two', tracksOf('Georgy Girl', 'Island of Dreams'), 'The Seekers')
    expect(scoreAlternatives(liveOn, [release('few', ['Georgy Girl', 'Island of Dreams'])])).toEqual([])
    expect(scoreAlternatives(liveOn, [release('half', ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride'])]).map((c) => c.albumId)).toEqual(['half'])
    const single = albumView('alb-one', 'One', tracksOf('Georgy Girl'), 'The Seekers')
    expect(scoreAlternatives(single, [release('any', ['Georgy Girl'])])).toEqual([])
    expect(scoreAlternatives(two, [release('both', ['Georgy Girl', 'Island of Dreams'])]).map((c) => c.albumId)).toEqual(['both'])
  })

  it('never offers the album itself', () => {
    expect(scoreAlternatives(liveOn, [release('alb-live', liveOn.tracks.map((t) => t.title))])).toEqual([])
  })

  it('orders by share, then fewer other tracks, then earliest year', () => {
    const four = ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride', 'A World of Our Own']
    const got = scoreAlternatives(liveOn, [
      release('three', ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride']),
      release('four-padded', [...four, 'Extra 1', 'Extra 2'], { year: '1970' }),
      release('four-late', four, { year: '1999' }),
      release('four-early', four, { year: '1980' }),
      release('four-undated', four, { year: '' })
    ])
    expect(got.map((c) => c.albumId)).toEqual(['four-early', 'four-late', 'four-undated', 'four-padded', 'three'])
  })

  it('keeps one entry per album, through the release holding the most songs', () => {
    const got = scoreAlternatives(liveOn, [
      release('hits', ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride'], { releaseId: 'rel-short' }),
      release('hits', ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride', 'A World of Our Own'], { releaseId: 'rel-long' }),
      release('hits', ['Georgy Girl', 'Island of Dreams', 'Morningtown Ride', 'A World of Our Own', 'Bonus'], { releaseId: 'rel-bonus' })
    ])
    expect(got).toHaveLength(1)
    expect(got[0]).toMatchObject({ releaseId: 'rel-long', extraCount: 0 })
  })

  it('counts a song the album holds twice once', () => {
    const twice = albumView('alb-2x', 'Twice', tracksOf('Georgy Girl', 'Island of Dreams', 'Georgy Girl (Remastered)', 'Morningtown Ride'), 'The Seekers')
    const [c] = scoreAlternatives(twice, [release('hits', ['Georgy Girl', 'Island of Dreams'])])
    expect(c).toMatchObject({ wantedCount: 3, shared: ['Georgy Girl', 'Island of Dreams'] })
  })
})

describe('findAvailable', () => {
  const candidate = (id: string): AlternativeCandidate => ({ albumId: id, releaseId: `r-${id}`, title: id, year: '1990', shared: ['a', 'b'], wantedCount: 3, extraCount: 0 })
  const shown = (c: AlternativeCandidate, _: string, source: AlbumAlternative['source']): AlbumAlternative => ({
    albumId: c.albumId,
    title: c.title,
    artist: 'The Seekers',
    year: c.year,
    kind: 'Compilation',
    coverUrl: null,
    source,
    shared: c.shared,
    sharedCount: c.shared.length,
    wantedCount: c.wantedCount,
    extraCount: c.extraCount
  })
  /** Torrent copies of the ids in `torrents`, whole YouTube Music matches of those in `youtube`; `broken` ones throw. */
  function checks(torrents: string[], youtube: string[], broken: string[] = []) {
    const calls: string[] = []
    const c: AvailabilityChecks<string> = {
      open: async (cand) => {
        calls.push(`open ${cand.albumId}`)
        if (broken.includes(cand.albumId)) throw new Error('503')
        return cand.albumId
      },
      torrent: async (id) => {
        calls.push(`torrent ${id}`)
        return torrents.includes(id)
      },
      youtube: async (id) => {
        calls.push(`youtube ${id}`)
        return youtube.includes(id)
      },
      show: shown
    }
    return { c, calls }
  }

  it('asks torrents first and YouTube Music only when there is no torrent', async () => {
    const { c, calls } = checks(['a'], ['a', 'b'])
    const got = await findAvailable([candidate('a'), candidate('b')], c)
    expect(got.albums.map((x) => [x.albumId, x.source])).toEqual([['a', 'torrent'], ['b', 'youtubeMusic']])
    expect(calls).toEqual(['open a', 'torrent a', 'open b', 'torrent b', 'youtube b'])
    expect(got.failed).toBe(false)
  })

  it('skips what neither has, and what cannot be asked about', async () => {
    const { c } = checks(['c'], [], ['b'])
    const got = await findAvailable([candidate('a'), candidate('b'), candidate('c')], c)
    expect(got).toEqual({ albums: [expect.objectContaining({ albumId: 'c', source: 'torrent' })], failed: false })
  })

  it(`stops once ${ALTERNATIVES_SHOWN} are found`, async () => {
    const ids = ['a', 'b', 'c', 'd', 'e']
    const { c, calls } = checks(ids, [])
    const seen: number[] = []
    const got = await findAvailable(ids.map(candidate), c, (albums) => seen.push(albums.length))
    expect(got.albums.map((x) => x.albumId)).toEqual(['a', 'b', 'c'])
    expect(calls).not.toContain('open d')
    expect(seen).toEqual([1, 2, 3])
  })

  it(`stops after looking at ${ALTERNATIVES_CHECKED}`, async () => {
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'g']
    const { c, calls } = checks(['g'], [])
    const got = await findAvailable(ids.map(candidate), c)
    expect(got.albums).toEqual([])
    expect(calls.filter((x) => x.startsWith('open'))).toHaveLength(ALTERNATIVES_CHECKED)
    expect(got.failed).toBe(false)
  })

  it('says it failed when every album looked at could not be asked about', async () => {
    const { c } = checks([], [], ['a', 'b'])
    expect(await findAvailable([candidate('a'), candidate('b')], c)).toEqual({ albums: [], failed: true })
    expect(await findAvailable([], c)).toEqual({ albums: [], failed: false })
  })
})

describe('grab.albumAlternatives', () => {
  let h: Harness
  beforeEach(() => {
    h = makeHarness()
    h.music.albums.set('alb-1', albumView('alb-1', 'Meteora Live', tracksOf('Foreword', 'Don’t Stay', 'Somewhere I Belong', 'Faint')))
    h.music.albums.set('alb-2', albumView('alb-2', 'Meteora', tracksOf('Foreword', 'Don’t Stay', 'Somewhere I Belong', 'Lying From You')))
    h.music.albums.set('alb-3', albumView('alb-3', 'Reanimation', tracksOf('Foreword', 'Faint', 'Numb')))
    h.music.tracklists.set('artist-1', [
      release('alb-1', ['Foreword', 'Don’t Stay', 'Somewhere I Belong', 'Faint']),
      release('alb-2', ['Foreword', 'Don’t Stay', 'Somewhere I Belong', 'Lying From You'], { albumTitle: 'Meteora' }),
      release('alb-3', ['Foreword', 'Faint', 'Numb'], { albumTitle: 'Reanimation' }),
      release('alb-4', ['Numb', 'Faint'], { albumTitle: 'Two Songs' })
    ])
  })

  it('offers the albums with a torrent, then those YouTube Music has whole, and says so as each is found', async () => {
    h.results = (q) => (q.album === 'Meteora' ? [raw('Linkin Park - Meteora (2003) MP3 320', 60)] : [])
    for (const t of ['Foreword', 'Faint', 'Numb']) h.yt.videos.set(t, { videoId: t, durationSeconds: 180 })
    const progress: AlbumAlternatives[] = []
    h.events.subscribe((event, payload) => {
      if (event === 'grab.albumAlternativesProgress') progress.push(payload as AlbumAlternatives)
    })
    const got = await h.grab.albumAlternatives('alb-1')
    expect(got).toMatchObject({ albumId: 'alb-1', complete: true, reason: null })
    expect(got.albums).toEqual([
      expect.objectContaining({ albumId: 'alb-2', title: 'Meteora', source: 'torrent', shared: ['Foreword', 'Don’t Stay', 'Somewhere I Belong'], sharedCount: 3, wantedCount: 4, extraCount: 1 }),
      expect.objectContaining({ albumId: 'alb-3', title: 'Reanimation', source: 'youtubeMusic', shared: ['Foreword', 'Faint'], sharedCount: 2, extraCount: 1 })
    ])
    // Meteora had a torrent: YouTube Music was never asked about it.
    expect(h.yt.asked).not.toContain('Lying From You')
    expect(progress.map((p) => [p.complete, p.albums.length])).toEqual([[false, 1], [false, 2]])
  })

  it('answers an empty list with a reason when MusicBrainz cannot be asked', async () => {
    h.music.tracklists.clear()
    expect(await h.grab.albumAlternatives('alb-1')).toEqual({ albumId: 'alb-1', albums: [], complete: true, reason: 'unreachable' })
  })

  it('walks once when asked twice at the same time', async () => {
    const opened = vi.spyOn(h.music.albums, 'get')
    const [a, b] = await Promise.all([h.grab.albumAlternatives('alb-1'), h.grab.albumAlternatives('alb-1')])
    expect(a).toBe(b)
    expect(opened.mock.calls.filter(([id]) => id === 'alb-1')).toHaveLength(1)
  })
})
