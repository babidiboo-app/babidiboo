// Deezer links through its public API (api.deezer.com, no key): /track, /album and /playlist answer in
// one request; a playlist's own answer carries its first 400 songs only, the rest come from
// /playlist/ID/tracks pages. "Nothing there" is an HTTP 200 carrying {"error":{…}}.
import { AppError } from '@shared/errors'
import type { PoliteClient } from '../../http/polite'
import { parseLink, type LinkRef } from './parse'
import { MAX_PAGES, MAX_SONGS, dig, isObject, lengthOf, missing, str, unreadable, type Found, type Song } from './found'

const API = 'https://api.deezer.com'

/** Deezer's quota error (too many requests); every other error means nothing readable there. */
const QUOTA = 4

/** The failure an answer carries, or null for a real answer. */
export function deezerFailure(answer: unknown): AppError | null {
  const error = dig(answer, 'error')
  if (!isObject(error)) return isObject(answer) ? null : unreadable('api.deezer.com')
  if (error.code === QUOTA) return new AppError('SERVICE_BUSY', 'Deezer asks to slow down')
  return missing(`Deezer: ${String(error.message ?? error.type ?? 'no data')}`)
}

function song(track: unknown): Song | null {
  const artist = str(dig(track, 'artist', 'name'))
  const title = str(dig(track, 'title'))
  return artist && title ? { artist, title, album: str(dig(track, 'album', 'title')), ...lengthOf(dig(track, 'duration')) } : null
}

const songs = (rows: unknown): Song[] => (Array.isArray(rows) ? rows.map(song).filter((s): s is Song => s !== null) : [])

export function parseDeezerTrack(answer: unknown): Found {
  const found = song(answer)
  if (!found) throw missing('Deezer track without artist or title')
  return { kind: 'song', song: found }
}

export function parseDeezerAlbum(answer: unknown): Found {
  const artist = str(dig(answer, 'artist', 'name'))
  const title = str(dig(answer, 'title'))
  if (!artist || !title) throw missing('Deezer album without artist or title')
  return { kind: 'album', artist, title }
}

export interface DeezerPlaylist {
  name: string | null
  /** How many songs Deezer says the playlist holds. */
  total: number
  /** The rows the answer carries (rows Deezer no longer has are dropped, so they count but do not show). */
  rows: number
  songs: Song[]
}

export function parseDeezerPlaylist(answer: unknown): DeezerPlaylist {
  const rows = dig(answer, 'tracks', 'data')
  const total = dig(answer, 'nb_tracks')
  return {
    name: str(dig(answer, 'title')),
    total: typeof total === 'number' ? total : 0,
    rows: Array.isArray(rows) ? rows.length : 0,
    songs: songs(rows)
  }
}

/** One /playlist/ID/tracks page: its songs, how many rows it had, and the next page's address. */
export function parseDeezerTracks(answer: unknown): { rows: number; songs: Song[]; next: string | null } {
  const rows = dig(answer, 'data')
  const next = str(dig(answer, 'next'))
  return { rows: Array.isArray(rows) ? rows.length : 0, songs: songs(rows), next: next?.startsWith(`${API}/`) ? next : null }
}

/** Where a share link lands: the page's own address (canonical, else og:url). */
export function deezerLanding(html: string): LinkRef | null {
  const at =
    /<link\s+rel="canonical"\s+href="([^"]+)"/i.exec(html)?.[1] ?? /<meta\s+property="og:url"\s+content="([^"]+)"/i.exec(html)?.[1] ?? null
  const ref = at ? parseLink(at.replaceAll('&amp;', '&')) : null
  return ref && ref.source === 'deezer' && ref.kind !== 'short' ? ref : null
}

export async function readDeezer(http: PoliteClient, ref: LinkRef): Promise<Found> {
  const ask = async (url: string): Promise<unknown> => {
    const answer = await http.json<unknown>({ url })
    const failure = deezerFailure(answer)
    if (failure) throw failure
    return answer
  }
  if (ref.kind === 'short') {
    // The share link redirects (followed by the client) to the item's own page.
    const landed = deezerLanding(await http.text({ url: ref.url }))
    if (!landed) throw missing(`Deezer share link leads nowhere: ${ref.url}`)
    return readDeezer(http, landed)
  }
  if (ref.kind === 'song') return parseDeezerTrack(await ask(`${API}/track/${ref.id}`))
  if (ref.kind === 'album') return parseDeezerAlbum(await ask(`${API}/album/${ref.id}`))
  const playlist = parseDeezerPlaylist(await ask(`${API}/playlist/${ref.id}`))
  const found = [...playlist.songs]
  let seen = playlist.rows
  let next: string | null = seen < playlist.total ? `${API}/playlist/${ref.id}/tracks?index=${seen}&limit=1000` : null
  for (let page = 0; next && page < MAX_PAGES && found.length < MAX_SONGS; page++) {
    const more = parseDeezerTracks(await ask(next))
    if (more.rows === 0) break
    found.push(...more.songs)
    seen += more.rows
    next = more.next
  }
  return { kind: 'playlist', name: playlist.name, songs: found.slice(0, MAX_SONGS) }
}
