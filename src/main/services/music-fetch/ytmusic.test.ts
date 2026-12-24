import { describe, expect, it } from 'vitest'
import { fixture, replay, type ReplayStep } from '@test/helpers/http'
import { AppError } from '@shared/errors'
import { createPoliteClient } from '../../http/polite'
import { createMatcher } from './matcher'
import { createYtMusicApi, parseAlbumPage, parseAlbumSearch, parseSongSearch, type Recipes } from './ytmusic'
import { bundledRecipe } from './recipe'

const r = bundledRecipe()

const songs = JSON.parse(fixture('music-fetch', 'search-songs.json'))
const albums = JSON.parse(fixture('music-fetch', 'search-albums.json'))
const page = JSON.parse(fixture('music-fetch', 'browse-album.json'))

describe('reading YouTube Music answers (recorded 2026-10-20)', () => {
  it('reads a songs search: title, artist, album, length, official audio or video', () => {
    const [first, second, , , fifth] = parseSongSearch(songs, r)
    expect(first).toEqual({
      videoId: '5qZQEq_C3vc',
      title: 'Numb',
      artist: 'Linkin Park',
      album: 'Meteora (Bonus Edition)',
      durationSeconds: 188,
      isSong: true
    })
    expect(second?.album).toBe('Meteora 20th Anniversary Edition')
    expect(fifth?.artist).toBe('XXXTENTACION')
    expect(parseSongSearch(songs, r)).toHaveLength(8)
  })

  it('reads an albums search: browse id, title, kind, artist', () => {
    const hits = parseAlbumSearch(albums, r)
    expect(hits[0]).toEqual({ browseId: 'MPREb_qMlbe7gLeuH', title: 'Meteora', type: 'Album', artist: 'Linkin Park' })
    expect(hits[3]?.type).toBe('Single')
  })

  it('reads an album page in album order with lengths', () => {
    const tracks = parseAlbumPage(page, r)
    expect(tracks).toHaveLength(13)
    expect(tracks[0]).toMatchObject({ videoId: 'U6R-twDkrcI', title: 'Foreword', durationSeconds: 14 })
    expect(tracks[12]).toMatchObject({ videoId: 'kXYiU_JCYtU', title: 'Numb', durationSeconds: 188 })
  })

  it('treats an answer of an unknown shape as empty, never as a crash', () => {
    expect(parseSongSearch({ contents: 'changed' }, r)).toEqual([])
    expect(parseAlbumSearch(null, r)).toEqual([])
    expect(parseAlbumPage([], r)).toEqual([])
  })
})

const search = (name: 'songs' | 'albums'): ReplayStep => ({
  url: 'https://music.youtube.com/youtubei/v1/search?prettyPrint=false',
  method: 'POST',
  body: name === 'songs' ? songs : albums
})
const browse: ReplayStep = { url: 'https://music.youtube.com/youtubei/v1/browse?prettyPrint=false', method: 'POST', body: page }

function setup(steps: ReplayStep[], recipes: Recipes = { current: () => r, bundled: () => r }) {
  const script = replay(steps)
  const http = createPoliteClient({ transport: script.transport, sleep: async () => {} })
  let paced = 0
  const api = createYtMusicApi(
    http,
    async () => void paced++,
    () => new Date('2026-10-20T10:00:00Z'),
    recipes
  )
  let clock = 0
  return { script, matcher: createMatcher(api, () => clock), paced: () => paced, advance: (ms: number) => (clock += ms) }
}

const numb = { artist: 'Linkin Park', title: 'Numb', album: 'Meteora', durationSeconds: 187 }

describe('match', () => {
  it('finds a track on its album page: two lookups (album search, album page), no song search', async () => {
    const { script, matcher, paced } = setup([search('albums'), browse])
    expect(await matcher.match(numb)).toEqual({ videoId: 'kXYiU_JCYtU', title: 'Numb', durationSeconds: 188 })
    script.assertDone()
    expect(paced()).toBe(2)
  })

  it('sends the site\'s own client name and yesterday\'s date as its version', async () => {
    const { script, matcher } = setup([search('albums'), browse])
    await matcher.match(numb)
    const body = JSON.parse(String(script.requests[0]?.body))
    expect(body.context.client).toMatchObject({ clientName: 'WEB_REMIX', clientVersion: '1.20261019.01.00' })
    expect(body.query).toBe('Linkin Park Meteora')
    expect(script.requests[0]?.headers?.['user-agent']).toMatch(/^babidiboo/)
  })

  it('serves the rest of the album from the one album lookup', async () => {
    const { script, matcher } = setup([search('albums'), browse])
    const faint = await matcher.match({ ...numb, title: 'Faint', durationSeconds: 163 })
    const figure = await matcher.match({ ...numb, title: 'Figure.09', durationSeconds: 198 })
    expect([faint?.videoId, figure?.videoId]).toEqual(['LYU-8IFcDPw', '6dEAeCHQrBs'])
    script.assertDone()
  })

  it('falls back to a song search for a track the album page lacks', async () => {
    const { script, matcher } = setup([search('albums'), browse, search('songs')])
    // "Runaway" is not on the Meteora page but the search holds it (Hybrid Theory, 3:04).
    const found = await matcher.match({ ...numb, title: 'Runaway', durationSeconds: 184 })
    expect(found?.videoId).toBe('xMyS6c2PeXU')
    script.assertDone()
  })

  it('searches songs directly when no album is named, and picks the right artist and length', async () => {
    const { script, matcher } = setup([search('songs')])
    const found = await matcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 187 })
    expect(found?.videoId).toBe('5qZQEq_C3vc')
    script.assertDone()
  })

  it('answers null when the track is not there (nothing passes the rules)', async () => {
    const { matcher } = setup([search('songs')])
    expect(await matcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 300 })).toBeNull()
  })

  it('remembers that an album is not on YouTube Music, so its tracks do not search again', async () => {
    const empty: ReplayStep = { ...search('albums'), body: { contents: {} } }
    const { script, matcher } = setup([empty, search('songs'), search('songs')])
    await matcher.match({ ...numb, album: 'Nonexistent Record' })
    await matcher.match({ ...numb, album: 'Nonexistent Record', title: 'Numb' })
    expect(script.requests.filter((r) => r.body && JSON.parse(String(r.body)).params?.startsWith('EgWKAQIY'))).toHaveLength(1)
  })

  it('looks the album up again after 30 minutes', async () => {
    const { script, matcher, advance } = setup([search('albums'), browse, search('albums'), browse])
    await matcher.match(numb)
    advance(31 * 60_000)
    await matcher.match(numb)
    script.assertDone()
  })

  it('does not remember a failed lookup as "not on YouTube Music"', async () => {
    const { script, matcher } = setup([
      { ...search('albums'), fail: new Error('offline') },
      search('albums'),
      browse
    ])
    await expect(matcher.match(numb)).rejects.toMatchObject({ code: 'NETWORK' } satisfies Partial<AppError>)
    expect(await matcher.match(numb)).toMatchObject({ videoId: 'kXYiU_JCYtU' })
    script.assertDone()
  })

  const hit = (browseId: string, title: string, artist: string) => ({
    musicResponsiveListItemRenderer: {
      navigationEndpoint: { browseEndpoint: { browseId } },
      flexColumns: [title, `Album • ${artist} • 2003`.split(' • ').flatMap((part, i) => (i ? [' • ', part] : [part]))].map((value) => ({
        musicResponsiveListItemFlexColumnRenderer: { text: { runs: (Array.isArray(value) ? value : [value]).map((text) => ({ text })) } }
      }))
    }
  })
  /** The album page the matcher opens for these album search hits; null when it takes none and searches the song. */
  const pageAsked = async (hits: unknown[], wanted = numb, opens = true): Promise<string | null> => {
    const { script, matcher } = setup([{ ...search('albums'), body: { contents: hits } }, opens ? browse : search('songs')])
    await matcher.match(wanted)
    script.assertDone()
    return script.requests.map((q) => JSON.parse(String(q.body)).browseId).find(Boolean) ?? null
  }

  it('takes the album by the same artist with the same title, not the first hit (a cover act, a deluxe edition)', async () => {
    expect(await pageAsked([hit('MPREb_cover', 'Meteora', 'Some Tribute Band'), hit('MPREb_deluxe', 'Meteora (Deluxe Edition)', 'Linkin Park'), hit('MPREb_real', 'Meteora', 'Linkin Park')])).toBe('MPREb_real')
  })

  it('takes a stylised spelling of the title ("Elv1s: 30 #1 Hits" is "Elvis 30 #1 Hits"), the exact spelling first', async () => {
    const elvis = { artist: 'Elvis Presley', title: 'Numb', album: 'Elv1s: 30 #1 Hits', durationSeconds: 187 }
    const expanded = hit('MPREb_expanded', 'Elvis 30 #1 Hits (Expanded Edition)', 'Elvis Presley')
    expect(await pageAsked([expanded, hit('MPREb_elvis', 'Elvis 30 #1 Hits', 'Elvis Presley')], elvis)).toBe('MPREb_elvis')
    expect(await pageAsked([hit('MPREb_elvis', 'Elvis 30 #1 Hits', 'Elvis Presley'), hit('MPREb_exact', 'Elv1s: 30 #1 Hits', 'Elvis Presley')], elvis)).toBe('MPREb_exact')
  })

  it('does not take another album whose title is one letter off a short title ("Meteor" for "Meteora")', async () => {
    expect(await pageAsked([hit('MPREb_other', 'Meteor', 'Linkin Park')], numb, false)).toBeNull()
  })
})

describe('when YouTube changes its answers', () => {
  // YouTube renames the row key: the bundled recipe reads nothing, a learned recipe that knows the new key reads it all.
  const renamed = JSON.parse(JSON.stringify(songs).replaceAll('"musicResponsiveListItemRenderer"', '"musicListRowRenderer"'))
  const learned = { ...r, sequence: r.sequence + 1, row: 'musicListRowRenderer' }

  it('a learned recipe reads the new shape the bundled one cannot', async () => {
    expect(parseSongSearch(renamed, r)).toEqual([])
    const { script, matcher } = setup([{ ...search('songs'), body: renamed }], { current: () => learned, bundled: () => r })
    expect(await matcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 187 })).toMatchObject({ videoId: '5qZQEq_C3vc' })
    script.assertDone()
  })

  it('a learned recipe that reads nothing falls back to the bundled one on the same answer, without asking again', async () => {
    const { script, matcher } = setup([search('songs')], { current: () => learned, bundled: () => r })
    expect(await matcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 187 })).toMatchObject({ videoId: '5qZQEq_C3vc' })
    script.assertDone()
  })

  it('a learned recipe whose request YouTube refuses is retried once with the bundled one', async () => {
    const asksWrongly = { ...learned, songsParams: 'broken' }
    const { script, matcher } = setup([{ ...search('songs'), status: 400, body: {} }, search('songs')], { current: () => asksWrongly, bundled: () => r })
    expect(await matcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 187 })).toMatchObject({ videoId: '5qZQEq_C3vc' })
    expect(script.requests.map((q) => JSON.parse(String(q.body)).params)).toEqual(['broken', r.songsParams])
  })

  it('a refusal with the bundled recipe in use is a plain failure, not a second request', async () => {
    const { script, matcher } = setup([{ ...search('songs'), status: 400, body: {} }])
    await expect(matcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 187 })).rejects.toMatchObject({ code: 'NETWORK' })
    script.assertDone()
  })
})
