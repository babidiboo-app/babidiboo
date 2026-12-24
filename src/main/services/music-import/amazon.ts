// Amazon Music's "Request your data" export: "Amazon Music.zip" holding CSV files, among them
// "Your Music Library/Playlists.csv" with one row per song of each playlist (Playlist Title, Track
// Name, Track Artist Name, Track Album Name). The person may also drop that CSV on its own. Kindle
// reading progress, account settings and the rest are ignored.
import { unzipSync } from 'fflate'
import type { ImportItem } from '@shared/types'
import { rowsOf } from './csv'
import { decode, isZip, ItemList, noLines, text, unreadable } from './items'

/** Parts of the playlist list's header, lower case. */
const TITLE = 'track name'
const ARTIST = 'track artist name'
const ALBUM = 'track album name'
const PLAYLIST = 'playlist title'

/**
 * One CSV, known by its header rather than its name: song rows need Track Name and Track Artist Name.
 * Rows with a Playlist Title sit in that playlist; without one they are saved songs (no real export
 * had such a file yet). Returns whether the file had the song columns.
 */
function readTable(source: string, playlists: ItemList, liked: ItemList): boolean {
  const [header, ...body] = rowsOf(source, ',')
  if (header === undefined) return false
  const names = header.map((h) => h.trim().toLowerCase())
  const titleAt = names.indexOf(TITLE)
  const artistAt = names.indexOf(ARTIST)
  if (titleAt < 0 || artistAt < 0) return false
  const albumAt = names.indexOf(ALBUM)
  const playlistAt = names.indexOf(PLAYLIST)
  for (const row of body) {
    const cell = (at: number): string | null => (at < 0 ? null : text(row[at]))
    // Every artist of a song, joined by commas ("Admiral T,Fanny J"): the first one is kept.
    const artist = text(cell(artistAt)?.split(',')[0])
    const line = { kind: 'song' as const, artist, title: cell(titleAt), album: cell(albumAt) }
    const playlist = cell(playlistAt)
    if (playlist !== null) playlists.add({ ...line, group: 'playlist', playlist })
    else liked.add({ ...line, group: 'liked', playlist: null })
  }
  return true
}

export function readAmazon(bytes: Uint8Array): ImportItem[] {
  const playlists = new ItemList()
  const liked = new ItemList()
  if (isZip(bytes)) {
    let files: Record<string, Uint8Array>
    try {
      files = unzipSync(bytes, { filter: (file) => /\.csv$/i.test(file.name) })
    } catch (cause) {
      throw unreadable('notAmazon', cause)
    }
    const names = Object.keys(files).sort()
    if (names.length === 0) throw unreadable('notAmazon')
    for (const name of names) readTable(decode(files[name]!), playlists, liked)
  } else if (!readTable(decode(bytes), playlists, liked)) throw unreadable('notAmazon')
  const items = [...liked.items, ...playlists.items]
  if (items.length === 0) throw noLines('amazon')
  return items
}
