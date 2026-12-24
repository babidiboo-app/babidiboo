import { describe, expect, it } from 'vitest'
import { parseLink } from './parse'

describe('reading what a pasted link names', () => {
  it.each([
    ['https://open.spotify.com/track/0DiWol3AO6WpXZgp0goxAV?si=abc', { source: 'spotify', kind: 'song', id: '0DiWol3AO6WpXZgp0goxAV' }],
    ['open.spotify.com/intl-fr/album/2noRn2Aes5aoNVsU6iWThc', { source: 'spotify', kind: 'album', id: '2noRn2Aes5aoNVsU6iWThc' }],
    ['https://open.spotify.com/embed/playlist/37i9dQZF1DX4UtSsGT1Sbe', { source: 'spotify', kind: 'playlist', id: '37i9dQZF1DX4UtSsGT1Sbe' }],
    ['spotify:track:0DiWol3AO6WpXZgp0goxAV', { source: 'spotify', kind: 'song', id: '0DiWol3AO6WpXZgp0goxAV' }],
    ['https://www.deezer.com/fr/track/3135556', { source: 'deezer', kind: 'song', id: '3135556' }],
    ['https://deezer.com/album/302127', { source: 'deezer', kind: 'album', id: '302127' }],
    ['https://www.deezer.com/en/playlist/908622995?utm=x', { source: 'deezer', kind: 'playlist', id: '908622995' }],
    ['https://link.deezer.com/s/31ABCdef', { source: 'deezer', kind: 'short', url: 'https://link.deezer.com/s/31ABCdef' }],
    ['https://music.youtube.com/watch?v=fa5IWHDbftI&list=RDAMVM', { source: 'youtubeMusic', kind: 'song', id: 'fa5IWHDbftI' }],
    ['https://www.youtube.com/watch?v=dQw4w9WgXcQ', { source: 'youtubeMusic', kind: 'song', id: 'dQw4w9WgXcQ' }],
    ['https://youtu.be/dQw4w9WgXcQ?t=10', { source: 'youtubeMusic', kind: 'song', id: 'dQw4w9WgXcQ' }],
    ['https://music.youtube.com/browse/MPREb_7ltM34kr0mH', { source: 'youtubeMusic', kind: 'album', id: 'MPREb_7ltM34kr0mH' }],
    [
      'https://music.youtube.com/playlist?list=OLAK5uy_mz6eafmqdRHSaR4IwG0ll6J6rgv0_ZpGw',
      { source: 'youtubeMusic', kind: 'album', id: 'OLAK5uy_mz6eafmqdRHSaR4IwG0ll6J6rgv0_ZpGw' }
    ],
    [
      'https://music.youtube.com/playlist?list=PL0GvsLQil0MmYC96KEs_7dTNsLm1PS6JX',
      { source: 'youtubeMusic', kind: 'playlist', id: 'PL0GvsLQil0MmYC96KEs_7dTNsLm1PS6JX' }
    ]
  ])('%s', (text, ref) => {
    expect(parseLink(`  ${text} `)).toEqual(ref)
  })

  it.each([
    'https://open.spotify.com/artist/4tZwfgrHOc3mvqYlEYSvVi',
    'spotify:artist:4tZwfgrHOc3mvqYlEYSvVi',
    'https://www.deezer.com/fr/artist/27',
    'https://music.youtube.com/channel/UC_kRDKYrUlrbtrSiyu5Tflg',
    'https://example.com/track/123',
    'Daft Punk One More Time'
  ])('is not a link we read: %s', (text) => {
    expect(parseLink(text)).toBeNull()
  })
})
