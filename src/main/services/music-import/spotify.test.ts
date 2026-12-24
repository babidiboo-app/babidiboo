import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import { importKey, readExport } from './index'

const json = (value: unknown): Uint8Array => strToU8(JSON.stringify(value))

const library = {
  tracks: [
    { artist: 'Linkin Park', album: 'Hybrid Theory', track: 'In the End', uri: 'spotify:track:1' },
    { artist: ' Linkin Park ', album: 'Meteora', track: 'Numb ', uri: 'spotify:track:2' }
  ],
  albums: [
    { artist: 'Linkin Park', album: 'Hybrid Theory', uri: 'spotify:album:1' },
    { artist: 'Linkin Park', album: 'Reanimation', uri: 'spotify:album:2' }
  ],
  artists: [{ name: 'Linkin Park', uri: 'spotify:artist:1' }],
  shows: [{ name: 'Some Podcast', publisher: 'Someone', uri: 'spotify:show:1' }],
  episodes: [],
  bannedTracks: []
}

const song = (trackName: string, albumName: string) => ({
  track: { trackName, artistName: 'Linkin Park', albumName, trackUri: 'spotify:track:x' },
  episode: null,
  localTrack: null,
  addedDate: '2024-01-01'
})

const playlists = {
  playlists: [
    {
      name: 'Gym',
      lastModifiedDate: '2024-01-01',
      items: [
        song('Numb', 'Meteora'),
        { track: null, episode: { episodeName: 'Talk', showName: 'Some Podcast' }, localTrack: null },
        { track: null, episode: null, localTrack: { uri: 'spotify:local:x' } },
        song('Numb', 'Meteora'),
        { track: { trackName: '', artistName: 'Linkin Park', albumName: 'Meteora' } },
        song('In the End', 'Hybrid Theory')
      ]
    },
    { name: 'Chill', lastModifiedDate: '2024-01-02', items: [song('Numb', 'Meteora')] }
  ]
}

describe('a Spotify export', () => {
  it('reads albums, liked songs, then each playlist from the zip, ignoring streaming history', () => {
    const zip = zipSync({
      'Spotify Account Data/Playlist1.json': json(playlists),
      'Spotify Account Data/StreamingHistory_music_0.json': json([
        { endTime: '2024-01-01 10:00', artistName: 'Linkin Park', trackName: 'Faint', msPlayed: 1000 }
      ]),
      'Spotify Account Data/YourLibrary.json': json(library)
    })
    const file = readExport('spotify', 'my_spotify_data.zip', zip)
    expect(file.source).toBe('spotify')
    expect(file.items.map((i) => [i.group, i.playlist, i.kind, i.title, i.album])).toEqual([
      ['albums', null, 'album', 'Hybrid Theory', null],
      ['albums', null, 'album', 'Reanimation', null],
      ['liked', null, 'song', 'In the End', 'Hybrid Theory'],
      ['liked', null, 'song', 'Numb', 'Meteora'],
      ['playlist', 'Gym', 'song', 'Numb', 'Meteora'],
      ['playlist', 'Gym', 'song', 'In the End', 'Hybrid Theory'],
      ['playlist', 'Chill', 'song', 'Numb', 'Meteora']
    ])
    expect(file.items.every((i) => i.artist === 'Linkin Park')).toBe(true)
  })

  it('gives a song the same key wherever it sits', () => {
    const zip = zipSync({ 'YourLibrary.json': json(library), 'Playlist1.json': json(playlists) })
    const numb = readExport('spotify', 'export.zip', zip).items.filter((i) => i.title === 'Numb')
    expect(numb).toHaveLength(3)
    expect(new Set(numb.map((i) => i.key))).toEqual(new Set([importKey('song', 'Linkin Park', 'Numb', 'Meteora')]))
    expect(importKey('song', ' LINKIN   Park', 'Numb', 'Météora')).toBe('song|linkin park|numb|meteora')
  })

  it('reads a JSON file dropped on its own, by what it holds', () => {
    const fromLibrary = readExport('spotify', 'whatever.json', json(library))
    expect(fromLibrary.items).toHaveLength(4)
    const fromPlaylists = readExport('spotify', 'whatever.json', json(playlists))
    expect(fromPlaylists.items.map((i) => i.playlist)).toEqual(['Gym', 'Gym', 'Chill'])
  })

  it('says so when the file holds no music', () => {
    const history = json([{ artistName: 'Linkin Park', trackName: 'Numb', msPlayed: 1 }])
    expect(() => readExport('spotify', 'StreamingHistory0.json', history)).toThrowError('noSpotifyLines')
    const zip = zipSync({ 'StreamingHistory0.json': history })
    expect(() => readExport('spotify', 'export.zip', zip)).toThrowError(AppError)
  })

  it('says so when the file cannot be read', () => {
    expect(() => readExport('spotify', 'x.json', strToU8('{ not json'))).toThrowError('notSpotify')
    const broken = zipSync({ 'YourLibrary.json': json(library) }).slice(0, 40)
    expect(() => readExport('spotify', 'x.zip', broken)).toThrowError('badZip')
    try {
      readExport('spotify', 'x.json', strToU8('{ not json'))
    } catch (e) {
      expect((e as AppError).code).toBe('INVALID_REQUEST')
    }
  })
})
