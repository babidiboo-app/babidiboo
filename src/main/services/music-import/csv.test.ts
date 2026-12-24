import { strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { readExport } from './index'

const read = (text: string, name = 'My Mix.csv') => readExport('csv', name, strToU8(text)).items

describe('a CSV export', () => {
  it('reads a semicolon file with a BOM, CRLF, quotes, "" escapes and newlines inside cells', () => {
    const items = read(
      '\uFEFFArtist;Title;Album\r\n' +
        'Linkin Park;Numb;Meteora\r\n' +
        'Linkin Park;"In the End; live";"Hybrid ""Theory"""\r\n' +
        'Linkin Park;"Papercut\nDemo";Hybrid Theory\r\n'
    )
    expect(items.map((i) => [i.title, i.album, i.group, i.playlist])).toEqual([
      ['Numb', 'Meteora', 'playlist', 'My Mix'],
      ['In the End; live', 'Hybrid "Theory"', 'playlist', 'My Mix'],
      ['Papercut\nDemo', 'Hybrid Theory', 'playlist', 'My Mix']
    ])
    expect(items[0]).toMatchObject({ kind: 'song', artist: 'Linkin Park', key: 'song|linkin park|numb|meteora' })
  })

  it('reads Exportify-style headers, keeps the first of many artists and the Playlist column', () => {
    const items = read(
      'Track URI,Track Name,Artist Name(s),Album Name,Playlist\n' +
        'spotify:track:1,In the End,"Linkin Park, Jay-Z",Hybrid Theory,Gym\n' +
        'spotify:track:2,Numb, Linkin Park ,Meteora,Gym\n' +
        'spotify:track:2,Numb,Linkin Park,Meteora,Gym\n' +
        'spotify:track:2,Numb,Linkin Park,Meteora,Chill\n'
    )
    expect(items.map((i) => [i.artist, i.title, i.playlist])).toEqual([
      ['Linkin Park', 'In the End', 'Gym'],
      ['Linkin Park', 'Numb', 'Gym'],
      ['Linkin Park', 'Numb', 'Chill']
    ])
  })

  it('keeps the commas of a single Artist column, reads tabs, an album-only row and skips rows without an artist', () => {
    const items = read('artist\ttitle\talbum\nTyler, The Creator\tEarfquake\tIgor\nLinkin Park\t\tReanimation\n\tNumb\tMeteora\n')
    expect(items).toEqual([
      expect.objectContaining({ kind: 'song', artist: 'Tyler, The Creator', title: 'Earfquake' }),
      {
        key: 'album|linkin park|reanimation|',
        kind: 'album',
        artist: 'Linkin Park',
        title: 'Reanimation',
        album: null,
        group: 'albums',
        playlist: null
      }
    ])
  })

  it('names the columns it needs when they are missing', () => {
    expect(() => read('Name,Album\nLinkin Park,Hybrid Theory\n')).toThrowError('csvColumns')
    expect(() => read('Artist,Year\nLinkin Park,2000\n')).toThrowError('csvColumns')
  })

  it('says so when there is nothing to read', () => {
    expect(() => read('')).toThrowError('noCsvLines')
    expect(() => read('\uFEFFArtist,Title\r\n')).toThrowError('noCsvLines')
    expect(() => read('Artist,Title\n,Numb\n')).toThrowError('noCsvLines')
  })
})
