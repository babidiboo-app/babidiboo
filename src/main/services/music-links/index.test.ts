import { describe, expect, it } from 'vitest'
import { fixture, replay, type ReplayStep } from '@test/helpers/http'
import { AppError } from '@shared/errors'
import { createPoliteClient } from '../../http/polite'
import { bundledRecipe } from '../music-fetch/recipe'
import { createMusicLinks, type LinkProblem } from '.'
import { youtubeSong } from './youtube'

// Answers recorded from the real services on 2026-12-17, trimmed.
const json = (name: string): object => JSON.parse(fixture('music-links', name))
const html = (name: string): string => fixture('music-links', name)
const YT = 'https://music.youtube.com/youtubei/v1'

function links(steps: ReplayStep[]) {
  const script = replay(steps)
  const r = bundledRecipe()
  const service = createMusicLinks({
    http: createPoliteClient({ transport: script.transport, sleep: async () => {} }),
    recipes: { current: () => r, bundled: () => r },
    say: (problem: LinkProblem) => `say:${problem}`,
    pace: async () => {},
    now: () => Date.UTC(2026, 11, 17)
  })
  return { service, script }
}

async function failure(promise: Promise<unknown>): Promise<AppError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  if (!(error instanceof AppError)) throw new Error(`expected an AppError, got ${String(error)}`)
  return error
}

describe('Deezer links', () => {
  it('reads a song with its album', async () => {
    const { service, script } = links([{ url: 'https://api.deezer.com/track/3135556', body: json('deezer-track.json') }])
    const read = await service.read('https://www.deezer.com/fr/track/3135556')
    expect(read).toMatchObject({ source: 'deezer', kind: 'song', name: 'Harder, Better, Faster, Stronger' })
    expect(read.items).toEqual([
      expect.objectContaining({ kind: 'song', artist: 'Daft Punk', title: 'Harder, Better, Faster, Stronger', album: 'Discovery', group: 'liked', durationSeconds: 226 })
    ])
    script.assertDone()
  })

  it('reads a playlist past the 400 songs Deezer gives at first', async () => {
    const { service, script } = links([
      { url: 'https://api.deezer.com/playlist/2678731064', body: json('deezer-playlist-big.json') },
      { url: 'https://api.deezer.com/playlist/2678731064/tracks?index=400&limit=1000', body: json('deezer-playlist-big-tracks.json') }
    ])
    const read = await service.read('https://www.deezer.com/playlist/2678731064')
    expect(read).toMatchObject({ kind: 'playlist', name: 'best of rock' })
    // 1059 rows; a song listed twice in the playlist is kept once.
    expect(read.items.length).toBeGreaterThan(1000)
    expect(read.items.length).toBeLessThanOrEqual(1059)
    // The second page follows the first one's last song.
    const boundary = read.items.findIndex((item) => item.title === "God Knows I'm Trying")
    expect(read.items[boundary + 1]?.title).toBe('Blues In The Night')
    expect(read.items.at(-1)).toMatchObject({ title: 'Funky Mama', group: 'playlist', playlist: 'best of rock' })
    script.assertDone()
  })

  it('says nothing is there for a removed song', async () => {
    const { service } = links([{ url: 'https://api.deezer.com/track/999999999999', body: json('deezer-not-found.json') }])
    const error = await failure(service.read('deezer.com/track/999999999999'))
    expect(error).toMatchObject({ code: 'NOT_FOUND', message: 'say:notFound' })
  })
})

describe('Spotify links', () => {
  it('reads a song page with its album', async () => {
    const { service } = links([{ url: 'https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV', body: html('spotify-track.html') }])
    const read = await service.read('https://open.spotify.com/intl-fr/track/0DiWol3AO6WpXZgp0goxAV?si=1')
    expect(read.items).toEqual([expect.objectContaining({ kind: 'song', artist: 'Daft Punk', title: 'One More Time', album: 'Discovery' })])
  })

  it('reads an album page', async () => {
    const { service } = links([{ url: 'https://open.spotify.com/album/2noRn2Aes5aoNVsU6iWThc', body: html('spotify-album.html') }])
    const read = await service.read('spotify:album:2noRn2Aes5aoNVsU6iWThc')
    expect(read).toMatchObject({ source: 'spotify', kind: 'album', name: 'Discovery' })
    expect(read.items).toEqual([expect.objectContaining({ kind: 'album', artist: 'Daft Punk', title: 'Discovery', group: 'albums' })])
  })

  it('reads a playlist from its embed page, in order, and counts the songs past its first 100', async () => {
    const { service } = links([
      { url: 'https://open.spotify.com/embed/playlist/37i9dQZF1DX4UtSsGT1Sbe', body: html('spotify-embed-playlist.html') },
      { url: 'https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe', body: html('spotify-playlist.html') }
    ])
    const read = await service.read('https://open.spotify.com/playlist/37i9dQZF1DX4UtSsGT1Sbe')
    expect(read).toMatchObject({ kind: 'playlist', name: 'All Out 80s', unread: 50 })
    expect(read.items).toHaveLength(100)
    // The embed page gives each length in milliseconds (220626).
    expect(read.items[0]).toMatchObject({ artist: 'Duran Duran', title: 'Hungry Like the Wolf - 2009 Remaster', album: null, playlist: 'All Out 80s', durationSeconds: 221 })
    expect(read.items.at(-1)).toMatchObject({ artist: 'Technotronic', title: 'Pump Up The Jam' })
  })

  it('says nothing is there for a private or removed playlist (the page answers 200)', async () => {
    const { service } = links([{ url: 'https://open.spotify.com/embed/playlist/37i9dQZF1DX0000000000', body: html('spotify-embed-not-found.html') }])
    const error = await failure(service.read('https://open.spotify.com/playlist/37i9dQZF1DX0000000000'))
    expect(error).toMatchObject({ code: 'NOT_FOUND', message: 'say:notFound' })
  })
})

describe('YouTube Music links', () => {
  it('reads a song with its album', async () => {
    const { service, script } = links([{ url: `${YT}/next?prettyPrint=false`, method: 'POST', body: json('ytmusic-next-song.json') }])
    const read = await service.read('https://music.youtube.com/watch?v=fa5IWHDbftI')
    expect(read.items).toEqual([expect.objectContaining({ artist: 'Daft Punk', title: 'One More Time', album: 'Discovery' })])
    expect(JSON.parse(String(script.requests[0]?.body))).toMatchObject({ videoId: 'fa5IWHDbftI' })
  })

  it('reads a plain YouTube video: the artist, no album', async () => {
    const { service } = links([{ url: `${YT}/next?prettyPrint=false`, method: 'POST', body: json('ytmusic-next-video.json') }])
    const read = await service.read('https://youtu.be/dQw4w9WgXcQ')
    expect(read.items).toEqual([expect.objectContaining({ artist: 'Rick Astley', title: 'Never Gonna Give You Up', album: null })])
  })

  it('reads an album, by its page or by its list', async () => {
    const page = links([{ url: `${YT}/browse?prettyPrint=false`, method: 'POST', body: json('ytmusic-album.json') }])
    expect((await page.service.read('https://music.youtube.com/browse/MPREb_7ltM34kr0mH')).items).toEqual([
      expect.objectContaining({ kind: 'album', artist: 'Daft Punk', title: 'Discovery' })
    ])
    const list = links([{ url: `${YT}/browse?prettyPrint=false`, method: 'POST', body: json('ytmusic-album-list.json') }])
    expect((await list.service.read('https://music.youtube.com/playlist?list=OLAK5uy_mz6eafmqdRHSaR4IwG0ll6J6rgv0_ZpGw')).items).toEqual([
      expect.objectContaining({ kind: 'album', artist: 'Daft Punk', title: 'Discovery' })
    ])
    expect(JSON.parse(String(list.script.requests[0]?.body))).toMatchObject({ browseId: 'VLOLAK5uy_mz6eafmqdRHSaR4IwG0ll6J6rgv0_ZpGw' })
  })

  it('reads a playlist page after page, and the song out of a fan upload title', async () => {
    const more = json('ytmusic-playlist-more.json')
    // The last page: the same rows' shape without a further page.
    const last = JSON.parse(JSON.stringify(more).replaceAll('"continuationItemRenderer"', '"gone"'))
    const { service, script } = links([
      { url: `${YT}/browse?prettyPrint=false`, method: 'POST', body: json('ytmusic-playlist.json') },
      { url: `${YT}/browse?prettyPrint=false`, method: 'POST', body: more },
      { url: `${YT}/browse?prettyPrint=false`, method: 'POST', body: last }
    ])
    const read = await service.read('https://music.youtube.com/playlist?list=PL0GvsLQil0MmYC96KEs_7dTNsLm1PS6JX')
    expect(read.name).toBe('Top 500 Classic Rock songs')
    expect(read.items.slice(0, 5).map((item) => [item.artist, item.title])).toEqual([
      ['Queen', 'Bohemian Rhapsody'],
      ['AC/DC', 'Highway to Hell (Live)'],
      ['Metallica', 'Enter Sandman (Live with the SFSO)'],
      ['pink floyd', 'another brick in the wall'],
      [expect.any(String), "Livin' On A Prayer"]
    ])
    // The repeated last page adds nothing new.
    expect(read.items).toHaveLength(7)
    expect(JSON.parse(String(script.requests[1]?.body))).toHaveProperty('continuation')
    script.assertDone()
  })

  it('says nothing is there for an unknown playlist', async () => {
    const { service } = links([{ url: `${YT}/browse?prettyPrint=false`, method: 'POST', body: json('ytmusic-browse-not-found.json') }])
    const error = await failure(service.read('https://music.youtube.com/playlist?list=PLnothingnothingnothing'))
    expect(error).toMatchObject({ code: 'NOT_FOUND', message: 'say:notFound' })
  })

  it('reads the song out of an upload title', () => {
    expect(youtubeSong('Linkin Park - Numb (Official Music Video) [HD]', 'Linkin Park', true, null)).toEqual({
      artist: 'Linkin Park',
      title: 'Numb',
      album: null
    })
    // Spelling slip between the title and the channel name.
    expect(youtubeSong('Linkin Prak - Numb', 'Linkin Park', true, null)?.title).toBe('Numb')
    // An artist's own song whose title holds a dash stays whole.
    expect(youtubeSong('Wish You Were Here - 2011 Remaster', 'Pink Floyd - Topic', true, 'Wish You Were Here')).toEqual({
      artist: 'Pink Floyd',
      title: 'Wish You Were Here - 2011 Remaster',
      album: 'Wish You Were Here'
    })
  })
})

it('turns away a link that is not a song, album or playlist', async () => {
  const { service, script } = links([])
  const error = await failure(service.read('https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi'))
  expect(error).toMatchObject({ code: 'INVALID_REQUEST', message: 'say:unsupported' })
  expect(script.requests).toHaveLength(0)
})
