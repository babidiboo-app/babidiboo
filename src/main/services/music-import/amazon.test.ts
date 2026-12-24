import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { readExport } from './index'

const HEADER = '"Number of Followers","Playlist Title","Track Album Name","Track Artist Name","Track Name"'
/** Playlists.csv the way Amazon writes it: a BOM, LF, quotes only on some fields, artists joined by bare commas. */
const PLAYLISTS = strToU8(
  '\uFEFF' +
    [
      HEADER,
      '0,"Mon Discovery Mix","Disiz the End","disiz,Ribcage,Street Fabolous","J\'ai changé [Explicit]"',
      '0,"Mon Discovery Mix","Instinct Admiral","Admiral T,Fanny J","Bay Love [feat. Fanny J]"',
      '0,"Road Trip","Hybrid Theory","Linkin Park","In the End"'
    ].join('\n') +
    '\n'
)

// The folders of a real "Amazon Music.zip"; only Playlists.csv holds songs.
const real = zipSync({
  'Amazon Music/Your Music Library/Playlists.csv': PLAYLISTS,
  'Amazon Music/Your Music Library/On-Demand Playlists.csv': strToU8('"Eligibility","Last Updated Date","Music Territory","Title"\r\n"true","2026-01-01","FR","Hits"\r\n'),
  'Amazon Music/Your Music Account & Subscriptions/Reading Progress.csv': strToU8('"ASIN","Title","Author"\r\n"B00X","A Book","Someone"\r\n'),
  'Amazon Music/Additional Data/Digital.Content.Ownership/x.json': strToU8('{}')
})

const lines = (bytes: Uint8Array) =>
  readExport('amazon', 'Amazon Music.zip', bytes).items.map((i) => [i.group, i.playlist, i.kind, i.artist, i.title, i.album])

describe('an Amazon Music export', () => {
  it('reads each playlist with its first artist, ignoring the other files', () => {
    expect(lines(real)).toEqual([
      ['playlist', 'Mon Discovery Mix', 'song', 'disiz', "J'ai changé [Explicit]", 'Disiz the End'],
      ['playlist', 'Mon Discovery Mix', 'song', 'Admiral T', 'Bay Love [feat. Fanny J]', 'Instinct Admiral'],
      ['playlist', 'Road Trip', 'song', 'Linkin Park', 'In the End', 'Hybrid Theory']
    ])
  })

  it('reads Playlists.csv dropped on its own, and song rows without a playlist as saved songs', () => {
    expect(lines(PLAYLISTS)).toHaveLength(3)
    const saved = strToU8('"Track Name","Track Artist Name"\n"Numb","Linkin Park"\n')
    expect(lines(saved)).toEqual([['liked', null, 'song', 'Linkin Park', 'Numb', null]])
  })

  it('says so when the file holds no songs or is not an Amazon Music export', () => {
    const others = zipSync({ 'Amazon Music/Reading Progress.csv': strToU8('"ASIN","Title"\r\n"B00X","A Book"\r\n') })
    expect(() => readExport('amazon', 'x.zip', others)).toThrowError('noAmazonLines')
    expect(() => readExport('amazon', 'x.csv', strToU8(HEADER + '\r\n'))).toThrowError('noAmazonLines')
    expect(() => readExport('amazon', 'x.csv', strToU8('Artist,Title\nLinkin Park,Numb\n'))).toThrowError('notAmazon')
    expect(() => readExport('amazon', 'x.zip', zipSync({ 'YourLibrary.json': strToU8('{}') }))).toThrowError('notAmazon')
    expect(() => readExport('amazon', 'x.zip', real.slice(0, 60))).toThrowError('notAmazon')
  })
})
