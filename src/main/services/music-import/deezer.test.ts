import { strToU8, zipSync } from 'fflate'
import { describe, expect, it } from 'vitest'
import { importKey, readExport } from './index'

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;')

/** A sheet the way Deezer writes it: inline strings, every cell with its reference. */
const sheet = (rows: string[][]): Uint8Array =>
  strToU8(
    `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows
      .map(
        (row, r) =>
          `<row r="${r + 1}">${row
            .map((v, c) => `<c r="${String.fromCharCode(65 + c)}${r + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)
            .join('')}</row>`
      )
      .join('')}</sheetData></worksheet>`
  )

const xlsx = (sheets: string[][][], extra: Record<string, Uint8Array> = {}): Uint8Array =>
  zipSync({
    '[Content_Types].xml': strToU8('<Types/>'),
    'xl/workbook.xml': strToU8('<workbook/>'),
    ...Object.fromEntries(sheets.map((rows, i) => [`xl/worksheets/sheet${i + 1}.xml`, sheet(rows)])),
    ...extra
  })

const SONGS = ['Song Title', 'Artists', 'Album Title', 'ISRC', 'Link']
const PLAYLISTS = ['Playlist Title', 'Playlist Link', 'Status', 'Song Title', 'Artists', 'Album Title', 'ISRC', 'Track Link']

// The sheets of a real export (deezer-data_<id>.xlsx), in its order; account sheets carry no music.
const real = xlsx([
  [['User id', 'Email address'], ['1', 'someone@example.com']],
  [['Artist', 'Link'], ['Linkin Park', 'www.deezer.com/artist/92']],
  [SONGS, ['In the End', 'Linkin Park', 'Hybrid Theory', 'USWB10002407', 'www.deezer.com/track/676183'], ['Numb', 'Linkin Park', 'Meteora', 'USWB10300474', 'www.deezer.com/track/677232']],
  [
    PLAYLISTS,
    ['Gym', 'www.deezer.com/playlist/1', 'Private', 'Numb', 'Linkin Park', 'Meteora', 'USWB10300474', 'www.deezer.com/track/677232'],
    ['Gym', 'www.deezer.com/playlist/1', 'Private', 'Faint', 'Linkin Park', 'Meteora', '', ''],
    ['Gym', 'www.deezer.com/playlist/1', 'Private', 'Numb', 'Linkin Park', 'Meteora', 'USWB10300474', 'www.deezer.com/track/677232'],
    ['Rock & Chill', 'www.deezer.com/playlist/2', 'Public', 'In the End', 'Linkin Park', 'Hybrid Theory', '', '']
  ],
  [['Current Offer'], ['Deezer Free']]
])

describe('a Deezer export', () => {
  it('reads favourite tracks, then each playlist, ignoring artists and account sheets', () => {
    const file = readExport('deezer', 'deezer-data_1.xlsx', real)
    expect(file.source).toBe('deezer')
    expect(file.items.map((i) => [i.group, i.playlist, i.kind, i.artist, i.title, i.album])).toEqual([
      ['liked', null, 'song', 'Linkin Park', 'In the End', 'Hybrid Theory'],
      ['liked', null, 'song', 'Linkin Park', 'Numb', 'Meteora'],
      ['playlist', 'Gym', 'song', 'Linkin Park', 'Numb', 'Meteora'],
      ['playlist', 'Gym', 'song', 'Linkin Park', 'Faint', 'Meteora'],
      ['playlist', 'Rock & Chill', 'song', 'Linkin Park', 'In the End', 'Hybrid Theory']
    ])
    const numb = file.items.filter((i) => i.title === 'Numb')
    expect(new Set(numb.map((i) => i.key))).toEqual(new Set([importKey('song', 'Linkin Park', 'Numb', 'Meteora')]))
  })

  it('reads shared strings, sparse cells and an albums sheet', () => {
    const shared = strToU8(
      '<sst><si><t>Album Title</t></si><si><t>Artist</t></si><si><r><t>Hybrid</t></r><r><t xml:space="preserve"> Theory</t></r></si><si><t>Linkin Park</t></si></sst>'
    )
    const albums = strToU8(
      '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"/><c r="C2" t="s"><v>3</v></c></row></sheetData></worksheet>'
    )
    const file = readExport('deezer', 'x.xlsx', xlsx([], { 'xl/sharedStrings.xml': shared, 'xl/worksheets/sheet1.xml': albums }))
    expect(file.items).toEqual([
      { key: importKey('album', 'Linkin Park', 'Hybrid Theory', null), kind: 'album', artist: 'Linkin Park', title: 'Hybrid Theory', album: null, group: 'albums', playlist: null }
    ])
  })

  it('says so when the file holds no music or is not a Deezer export', () => {
    const empty = xlsx([[['Artist', 'Link'], ['Linkin Park', 'www.deezer.com/artist/92']]])
    expect(() => readExport('deezer', 'x.xlsx', empty)).toThrowError('noDeezerLines')
    expect(() => readExport('deezer', 'x.xlsx', strToU8('Song Title,Artists\nNumb,Linkin Park'))).toThrowError('notDeezer')
    expect(() => readExport('deezer', 'x.xlsx', zipSync({ 'YourLibrary.json': strToU8('{}') }))).toThrowError('notDeezer')
    expect(() => readExport('deezer', 'x.xlsx', real.slice(0, 60))).toThrowError('notDeezer')
  })
})
