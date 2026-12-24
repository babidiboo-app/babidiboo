// Which song, album or playlist a pasted link names (SPEC "Music — links"). Only the address is read
// here; what sits behind it is asked of the service afterwards. Anything else (an artist page, another
// site) is null: the screen then says which links it takes.
import type { LinkContents, LinkSource } from '@shared/types'

export type LinkKind = LinkContents['kind']

export type LinkRef =
  | { source: LinkSource; kind: LinkKind; id: string }
  /** A Deezer share link (link.deezer.com/s/…): the item shows only once its redirect is followed. */
  | { source: 'deezer'; kind: 'short'; url: string }

const KINDS: Record<string, LinkKind> = { track: 'song', album: 'album', playlist: 'playlist' }

/** YouTube video ids are 11 characters; list and album ids are longer but use the same alphabet. */
const VIDEO_ID = /^[\w-]{11}$/
const LIST_ID = /^[\w-]{10,}$/

/** An auto-generated YouTube album ("OLAK5uy_…") is a list in the address but an album to the person. */
const ALBUM_LIST = /^OLAK5uy_/

const youtubeList = (id: string): LinkRef => ({ source: 'youtubeMusic', kind: ALBUM_LIST.test(id) ? 'album' : 'playlist', id })

function spotify(path: string[]): LinkRef | null {
  // /intl-fr/track/ID, /embed/album/ID, /track/ID
  const parts = path.filter((part, at) => !(at === 0 && /^intl-[a-z-]+$/i.test(part)) && part !== 'embed')
  const kind = KINDS[parts[0] ?? '']
  const id = parts[1] ?? ''
  return kind && /^[A-Za-z0-9]+$/.test(id) && parts.length === 2 ? { source: 'spotify', kind, id } : null
}

function deezer(path: string[]): LinkRef | null {
  // /fr/track/ID, /en-gb/album/ID, /playlist/ID
  const parts = /^[a-z]{2}(-[a-z]{2})?$/i.test(path[0] ?? '') ? path.slice(1) : path
  const kind = KINDS[parts[0] ?? '']
  const id = parts[1] ?? ''
  return kind && /^\d+$/.test(id) && parts.length === 2 ? { source: 'deezer', kind, id } : null
}

function youtube(url: URL, path: string[]): LinkRef | null {
  const video = url.searchParams.get('v')
  const list = url.searchParams.get('list')
  // A song played from a playlist or album still names that song first.
  if (path[0] === 'watch') return video && VIDEO_ID.test(video) ? { source: 'youtubeMusic', kind: 'song', id: video } : null
  if (path[0] === 'playlist' && list && LIST_ID.test(list)) return youtubeList(list)
  if (path[0] === 'browse' && path.length === 2) {
    const id = path[1] ?? ''
    if (/^MPREb_[\w-]+$/.test(id)) return { source: 'youtubeMusic', kind: 'album', id }
    if (/^VL[\w-]{10,}$/.test(id)) return youtubeList(id.slice(2))
  }
  return null
}

/** The item a link names, or null when it is not a Spotify, Deezer or YouTube (Music) song, album or playlist link. */
export function parseLink(text: string): LinkRef | null {
  const typed = text.trim()
  const uri = /^spotify:(track|album|playlist):([A-Za-z0-9]+)$/i.exec(typed)
  if (uri) return { source: 'spotify', kind: KINDS[uri[1]!.toLowerCase()]!, id: uri[2]! }
  let url: URL
  try {
    url = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(typed) ? typed : `https://${typed}`)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const host = url.hostname.toLowerCase().replace(/^(www|m)\./, '')
  const path = url.pathname.split('/').filter(Boolean)
  switch (host) {
    case 'open.spotify.com':
    case 'play.spotify.com':
      return spotify(path)
    case 'deezer.com':
      return deezer(path)
    case 'link.deezer.com':
    case 'deezer.page.link':
      return path.length > 0 ? { source: 'deezer', kind: 'short', url: url.href } : null
    case 'music.youtube.com':
    case 'youtube.com':
      return youtube(url, path)
    case 'youtu.be':
      return path.length === 1 && VIDEO_ID.test(path[0]!) ? { source: 'youtubeMusic', kind: 'song', id: path[0]! } : null
    default:
      return null
  }
}
