// Spotify links without an account: the public web pages. A song or album page carries its data as
// base64 JSON (<script id="initialState">); a playlist is read from its embed page (__NEXT_DATA__),
// which lists the first 100 songs, artists but no albums. Spotify's own API refuses the anonymous
// token those pages hold, so a longer playlist cannot be read further: when the embed page is full,
// the playlist's own page (which lists only 30 songs, but says how many it holds) tells how many were left out.
import type { PoliteClient } from '../../http/polite'
import type { LinkKind } from './parse'
import { dig, isObject, lengthOf, missing, str, unreadable, type Found, type Song } from './found'

const HOST = 'open.spotify.com'
/** The most songs a playlist's embed page lists. */
const EMBED_CAP = 100

function script(html: string, id: string): string | null {
  const at = new RegExp(`<script id="${id}"[^>]*>([\\s\\S]*?)</script>`).exec(html)
  return at?.[1]?.trim() || null
}

/** The decoded initialState of a song or album page. */
function initialState(html: string): unknown {
  const encoded = script(html, 'initialState')
  if (!encoded) throw unreadable(HOST)
  try {
    return JSON.parse(Buffer.from(encoded, 'base64').toString('utf8'))
  } catch (error) {
    throw unreadable(HOST, error)
  }
}

/** A song page (open.spotify.com/track/ID) or an album page (/album/ID). */
export function parseSpotifyPage(html: string, kind: 'song' | 'album', id: string): Found {
  const entity = dig(initialState(html), 'entities', 'items', `spotify:${kind === 'song' ? 'track' : 'album'}:${id}`)
  if (!isObject(entity)) throw unreadable(HOST)
  const title = str(entity.name)
  // Only the first artist: the catalog match takes a credit naming more.
  if (kind === 'album') {
    const artist = str(dig(entity, 'artists', 'items', 0, 'profile', 'name'))
    if (!artist || !title) throw unreadable(HOST)
    return { kind: 'album', artist, title }
  }
  const artist = str(dig(entity, 'firstArtist', 'items', 0, 'profile', 'name'))
  if (!artist || !title) throw unreadable(HOST)
  return { kind: 'song', song: { artist, title, album: str(dig(entity, 'albumOfTrack', 'name')) } }
}

/**
 * A playlist's embed page (open.spotify.com/embed/playlist/ID). Each song's artists come as one line
 * ("Eurythmics, Annie Lennox, Dave Stewart"), kept whole: a band name can hold a comma ("Earth, Wind
 * & Fire"), and the catalog match takes a credit that names all or part of them.
 */
export function parseSpotifyEmbed(html: string): Found {
  const raw = script(html, '__NEXT_DATA__')
  if (!raw) throw unreadable(HOST)
  let data: unknown
  try {
    data = JSON.parse(raw)
  } catch (error) {
    throw unreadable(HOST, error)
  }
  // A playlist that is gone or private still answers 200, with the page's own 404 inside.
  if (dig(data, 'props', 'pageProps', 'status') === 404) throw missing('Spotify playlist not found')
  const entity = dig(data, 'props', 'pageProps', 'state', 'data', 'entity')
  const list = dig(entity, 'trackList')
  if (!Array.isArray(list)) throw unreadable(HOST)
  const songs: Song[] = []
  for (const row of list) {
    const artist = str(dig(row, 'subtitle'))
    const title = str(dig(row, 'title'))
    if (artist && title) songs.push({ artist, title, album: null, ...lengthOf(dig(row, 'duration'), 1000) })
  }
  return { kind: 'playlist', name: str(dig(entity, 'name')), songs, ...(list.length >= EMBED_CAP ? { unread: 0 } : {}) }
}

/** How many songs a playlist's own page (open.spotify.com/playlist/ID) says it holds; null when it does not say. */
export function parseSpotifyPlaylistTotal(html: string, id: string): number | null {
  const total = dig(initialState(html), 'entities', 'items', `spotify:playlist:${id}`, 'content', 'totalCount')
  return typeof total === 'number' && Number.isInteger(total) && total >= 0 ? total : null
}

export async function readSpotify(http: PoliteClient, kind: LinkKind, id: string): Promise<Found> {
  if (kind === 'playlist') {
    const found = parseSpotifyEmbed(await http.text({ url: `https://${HOST}/embed/playlist/${id}` }))
    // A full embed page (unread set) may be cut short: only then is the playlist page asked for its size.
    if (found.kind !== 'playlist' || found.unread === undefined) return found
    const total = await http
      .text({ url: `https://${HOST}/playlist/${id}` })
      .then((html) => parseSpotifyPlaylistTotal(html, id))
      .catch(() => null)
    return { ...found, unread: total === null ? 0 : Math.max(0, total - EMBED_CAP) }
  }
  return parseSpotifyPage(await http.text({ url: `https://${HOST}/${kind === 'song' ? 'track' : 'album'}/${id}` }), kind, id)
}
