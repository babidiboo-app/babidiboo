// "Any other service": a CSV file with Artist and Title columns (optional Album, Playlist), as
// written by Exportify, TuneMyMusic, Soundiiz or a spreadsheet. Excel in many countries writes ';'
// and some tools write tabs, so the separator is read from the header line.
import type { ImportItem } from '@shared/types'
import { decode, ItemList, noLines, text, unreadable } from './items'

const SEPARATORS = [',', ';', '\t']

/** The separator found most often in the header line, quoted names left out. */
function separatorOf(source: string): string {
  const counts = new Map(SEPARATORS.map((s) => [s, 0]))
  let quoted = false
  for (const char of source) {
    if (char === '"') quoted = !quoted
    else if (!quoted && (char === '\n' || char === '\r')) break
    else if (!quoted && counts.has(char)) counts.set(char, (counts.get(char) ?? 0) + 1)
  }
  return SEPARATORS.reduce((best, s) => ((counts.get(s) ?? 0) > (counts.get(best) ?? 0) ? s : best))
}

/** RFC 4180 rows: quoted fields may hold the separator, newlines and "" for a quote; CRLF or LF ends a row. */
export function rowsOf(source: string, separator: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  for (let i = 0; i < source.length; i++) {
    const char = source[i]
    if (quoted) {
      if (char !== '"') field += char
      else if (source[i + 1] === '"') {
        field += '"'
        i++
      } else quoted = false
    } else if (char === '"') quoted = true
    else if (char === separator) {
      row.push(field)
      field = ''
    } else if (char === '\n' || char === '\r') {
      if (char === '\r' && source[i + 1] === '\n') i++
      row.push(field)
      rows.push(row)
      row = []
      field = ''
    } else field += char
  }
  if (field !== '' || row.length > 0) {
    row.push(field)
    rows.push(row)
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''))
}

const ARTIST = ['artist', 'artist name(s)', 'artist name', 'artists']
const TITLE = ['title', 'track name', 'track', 'song']
const ALBUM = ['album', 'album name']
const PLAYLIST = ['playlist', 'playlist name']
/**
 * Columns that list every artist of a song ("Linkin Park, Jay-Z"): the first one is kept. A single
 * Artist column keeps its commas ("Tyler, The Creator").
 */
const MANY_ARTISTS = ['artist name(s)', 'artists']

export function readCsv(name: string, bytes: Uint8Array): ImportItem[] {
  const source = decode(bytes)
  const [header, ...body] = rowsOf(source, separatorOf(source))
  if (header === undefined) throw noLines('csv')
  const headers = header.map((h) => h.trim().toLowerCase())
  const column = (names: string[]): number => headers.findIndex((h) => names.includes(h))
  const artistAt = column(ARTIST)
  const titleAt = column(TITLE)
  const albumAt = column(ALBUM)
  const playlistAt = column(PLAYLIST)
  if (artistAt < 0 || (titleAt < 0 && albumAt < 0)) throw unreadable('csvColumns')
  const manyArtists = MANY_ARTISTS.includes(headers[artistAt] ?? '')
  const fileName = name.replace(/^.*[\\/]/, '').replace(/\.[^.]*$/, '')
  const list = new ItemList()
  for (const row of body) {
    const cell = (at: number): string | null => (at < 0 ? null : text(row[at]))
    const artistCell = cell(artistAt)
    const artist = manyArtists ? text(artistCell?.split(/[,;]/)[0]) : artistCell
    const title = cell(titleAt)
    const album = cell(albumAt)
    if (title !== null) {
      list.add({ kind: 'song', artist, title, album, group: 'playlist', playlist: cell(playlistAt) ?? fileName })
    } else if (album !== null) {
      list.add({ kind: 'album', artist, title: album, album: null, group: 'albums', playlist: null })
    }
  }
  if (list.items.length === 0) throw noLines('csv')
  return list.items
}
