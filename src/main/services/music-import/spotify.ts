// Spotify's "Download your data" export: a zip (usually under "Spotify Account Data/") holding
// YourLibrary.json (saved albums, liked songs) and Playlist1.json, Playlist2.json… The person may
// also drop one of those JSON files on its own. Streaming history, podcasts and the rest are ignored.
import { unzipSync } from 'fflate'
import type { ImportItem } from '@shared/types'
import { decode, isZip, ItemList, noLines, text, unreadable } from './items'

const LIBRARY = /^yourlibrary\.json$/i
const PLAYLIST = /^playlists?(\d*)\.json$/i

const parse = (bytes: Uint8Array): unknown => {
  try {
    return JSON.parse(decode(bytes))
  } catch (cause) {
    throw unreadable('notSpotify', cause)
  }
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [])

/** The three places a line can sit; kept apart so the result reads albums, liked, playlists whatever the zip's order. */
interface Parts {
  albums: ItemList
  liked: ItemList
  playlists: ItemList
}

function readLibrary(json: Record<string, unknown>, parts: Parts): void {
  for (const entry of list(json.albums)) {
    const album = record(entry)
    if (album === null) continue
    parts.albums.add({
      kind: 'album',
      artist: text(album.artist),
      title: text(album.album),
      album: null,
      group: 'albums',
      playlist: null
    })
  }
  for (const entry of list(json.tracks)) {
    const track = record(entry)
    if (track === null) continue
    parts.liked.add({
      kind: 'song',
      artist: text(track.artist),
      title: text(track.track),
      album: text(track.album),
      group: 'liked',
      playlist: null
    })
  }
}

function readPlaylists(json: Record<string, unknown>, parts: Parts): void {
  for (const entry of list(json.playlists)) {
    const playlist = record(entry)
    if (playlist === null) continue
    const name = text(playlist.name)
    for (const item of list(playlist.items)) {
      // Episodes and local files sit beside songs with track = null.
      const track = record(record(item)?.track)
      if (track === null) continue
      parts.playlists.add({
        kind: 'song',
        artist: text(track.artistName),
        title: text(track.trackName),
        album: text(track.albumName),
        group: 'playlist',
        playlist: name
      })
    }
  }
}

/** A JSON file by what it holds, not its name: a library has tracks or albums, a playlist file has playlists. */
function readJson(value: unknown, parts: Parts): void {
  const json = record(value)
  if (json === null) return
  if (Array.isArray(json.tracks) || Array.isArray(json.albums)) readLibrary(json, parts)
  if (Array.isArray(json.playlists)) readPlaylists(json, parts)
}

const basename = (path: string): string => path.slice(path.lastIndexOf('/') + 1)

function readZip(bytes: Uint8Array, parts: Parts): void {
  let files: Record<string, Uint8Array>
  try {
    // Only the library and playlist files are inflated; streaming history can be large.
    files = unzipSync(bytes, {
      filter: (file) => LIBRARY.test(basename(file.name)) || PLAYLIST.test(basename(file.name))
    })
  } catch (cause) {
    throw unreadable('badZip', cause)
  }
  const entries = Object.entries(files)
  const playlistNumber = (name: string): number => Number(PLAYLIST.exec(basename(name))?.[1] || 0)
  for (const [name, file] of entries) if (LIBRARY.test(basename(name))) readJson(parse(file), parts)
  const playlists = entries
    .filter(([name]) => PLAYLIST.test(basename(name)))
    .sort(([a], [b]) => playlistNumber(a) - playlistNumber(b))
  for (const [, file] of playlists) readJson(parse(file), parts)
}

export function readSpotify(bytes: Uint8Array): ImportItem[] {
  const parts: Parts = { albums: new ItemList(), liked: new ItemList(), playlists: new ItemList() }
  if (isZip(bytes)) readZip(bytes, parts)
  else readJson(parse(bytes), parts)
  const items = [...parts.albums.items, ...parts.liked.items, ...parts.playlists.items]
  if (items.length === 0) throw noLines('spotify')
  return items
}
