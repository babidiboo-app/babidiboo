// Deezer's "My personal data" export: one .xlsx workbook with a sheet per kind of data
// (8_favoriteSong, 11_playlistCreated…; empty kinds are left out, so the numbers have gaps).
// A sheet is known by its header row, not its name: favourite songs have Song Title + Artists,
// created playlists add Playlist Title (one row per song). Artists, history and the rest are ignored.
import { unzipSync } from 'fflate'
import type { ImportItem } from '@shared/types'
import { decode, isZip, ItemList, noLines, unreadable } from './items'

const SHEET = /^xl\/worksheets\/sheet(\d+)\.xml$/
const SHARED = 'xl/sharedStrings.xml'

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const unescapeXml = (text: string): string =>
  text.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (whole, name: string) => {
    if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? whole
    const code = name[1] === 'x' || name[1] === 'X' ? parseInt(name.slice(2), 16) : parseInt(name.slice(1), 10)
    return Number.isFinite(code) && code <= 0x10ffff ? String.fromCodePoint(code) : whole
  })

/** The text runs of an inline or shared string, joined: <t>Hybrid</t><t> Theory</t> → "Hybrid Theory". */
const runs = (xml: string): string =>
  unescapeXml([...xml.matchAll(/<t(?:\s[^>]*)?>([\s\S]*?)<\/t>/g)].map((m) => m[1]).join(''))

/** "AB12" → 27 (0-based column index). */
const column = (ref: string): number => {
  let n = 0
  for (const ch of ref.replace(/\d+$/, '')) n = n * 26 + (ch.toUpperCase().charCodeAt(0) - 64)
  return n - 1
}

/** A worksheet as rows of cell text, columns kept in place even when a cell is left out. */
function rows(xml: string, shared: string[]): string[][] {
  const out: string[][] = []
  for (const row of xml.matchAll(/<row\b[^>]*>([\s\S]*?)<\/row>/g)) {
    const cells: string[] = []
    let next = 0
    for (const cell of row[1]!.matchAll(/<c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
      const attrs = cell[1]!
      const body = cell[2] ?? ''
      const ref = /\br="([A-Z]+\d+)"/i.exec(attrs)?.[1]
      const at = ref ? column(ref) : next
      const type = /\bt="([^"]+)"/.exec(attrs)?.[1]
      const value = /<v>([\s\S]*?)<\/v>/.exec(body)?.[1]
      cells[at] =
        type === 's' ? (shared[Number(value)] ?? '') : type === 'inlineStr' || /<is>/.test(body) ? runs(body) : unescapeXml(value ?? '')
      next = at + 1
    }
    out.push(Array.from(cells, (c) => c ?? ''))
  }
  return out
}

/** The three places a line can sit; kept apart so the result reads albums, liked, playlists whatever the sheet order. */
interface Parts {
  albums: ItemList
  liked: ItemList
  playlists: ItemList
}

const header = (row: string[]) => {
  const names = row.map((h) => h.trim().toLowerCase())
  const at = (...wanted: string[]): number => names.findIndex((n) => wanted.includes(n))
  return {
    song: at('song title'),
    artist: at('artists', 'artist'),
    album: at('album title'),
    playlist: at('playlist title')
  }
}

function readSheet(table: string[][], parts: Parts): void {
  const [first, ...body] = table
  if (!first) return
  const col = header(first)
  if (col.artist < 0) return
  const cell = (row: string[], i: number): string | null => (i < 0 ? null : (row[i] ?? null))
  for (const row of body) {
    const artist = cell(row, col.artist)
    const album = cell(row, col.album)
    if (col.song >= 0) {
      const title = cell(row, col.song)
      if (col.playlist >= 0) {
        parts.playlists.add({ kind: 'song', artist, title, album, group: 'playlist', playlist: cell(row, col.playlist) })
      } else parts.liked.add({ kind: 'song', artist, title, album, group: 'liked', playlist: null })
    } else if (col.album >= 0) {
      // No real export had favourite albums yet; a sheet of albums would have these columns.
      parts.albums.add({ kind: 'album', artist, title: album, album: null, group: 'albums', playlist: null })
    }
  }
}

export function readDeezer(bytes: Uint8Array): ImportItem[] {
  if (!isZip(bytes)) throw unreadable('notDeezer')
  let files: Record<string, Uint8Array>
  try {
    files = unzipSync(bytes, { filter: (file) => file.name === SHARED || SHEET.test(file.name) })
  } catch (cause) {
    // A broken .xlsx is still "not a Deezer file we can read"; badZip's wording is about Spotify's zip.
    throw unreadable('notDeezer', cause)
  }
  const sheets = Object.keys(files)
    .filter((name) => SHEET.test(name))
    .sort((a, b) => Number(SHEET.exec(a)![1]) - Number(SHEET.exec(b)![1]))
  if (sheets.length === 0) throw unreadable('notDeezer')
  const sharedXml = files[SHARED]
  const shared = sharedXml ? [...decode(sharedXml).matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => runs(m[1]!)) : []
  const parts: Parts = { albums: new ItemList(), liked: new ItemList(), playlists: new ItemList() }
  for (const name of sheets) readSheet(rows(decode(files[name]!), shared), parts)
  const items = [...parts.albums.items, ...parts.liked.items, ...parts.playlists.items]
  if (items.length === 0) throw noLines('deezer')
  return items
}
