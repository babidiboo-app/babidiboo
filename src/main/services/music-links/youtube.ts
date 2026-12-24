// YouTube (Music) links through the same web endpoints the music.youtube.com site calls, asked the
// way the search recipe says (music-fetch/recipe.ts): `next` for one song (its title and the
// "Artist • Album • year" line), `browse` for an album page, or a playlist 100 songs at a time
// (each further page asked with the continuation the previous one ends with).
// A video uploaded by a fan names the song in its title ("pink floyd - another brick in the wall")
// and carries words like "(Official Video)": the song is read out of it.
import { AppError } from '@shared/errors'
import type { PoliteClient } from '../../http/polite'
import { artistsAgree } from '../music-fetch/matching'
import type { Recipe } from '../music-fetch/recipe'
import { listItems, type Recipes } from '../music-fetch/ytmusic'
import type { LinkKind } from './parse'
import { MAX_PAGES, MAX_SONGS, dig, missing, str, unreadable, type Found, type Json, type Song } from './found'

const ARTIST_PAGE = 'MUSIC_PAGE_TYPE_ARTIST'
const ALBUM_PAGE = 'MUSIC_PAGE_TYPE_ALBUM'

/** Words that only say what kind of upload it is: a bracket made of nothing else is dropped. */
const UPLOAD_WORDS = new Set(
  'official officiel officielle offizielles music musique video vidéo clip videoclip audio lyric lyrics paroles visualizer visualiser hd hq 4k mv with'.split(' ')
)

/** "Daft Punk - Topic" → "Daft Punk", "DaftPunkVEVO" → "DaftPunk". */
export const channelName = (name: string): string => name.replace(/\s*-\s*Topic$/i, '').replace(/\s*VEVO$/i, '').trim()

/** "Numb (Official Music Video) [HD]" → "Numb"; "Highway to Hell (Live)" stays. */
export function uploadTitle(title: string): string {
  return title
    .replace(/\s*[([]([^()[\]]*)[)\]]/g, (whole, inside: string) => {
      const words = inside.toLowerCase().split(/[\s/-]+/).filter(Boolean)
      return words.length > 0 && words.every((word) => UPLOAD_WORDS.has(word)) ? '' : whole
    })
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The song a YouTube row names. `fromArtist`: the uploader is the artist's own page; otherwise a title
 * reading "Artist - Title" names the artist itself. The left part matching the uploader (spelling slips
 * allowed) is dropped either way.
 */
export function youtubeSong(title: string, uploader: string, fromArtist: boolean, album: string | null): Song | null {
  let artist = channelName(uploader)
  let name = uploadTitle(title)
  const dash = /\s+[-–—]\s+/.exec(name)
  if (dash) {
    const left = name.slice(0, dash.index).trim()
    const right = name.slice(dash.index + dash[0].length).trim()
    if (left && right && (artistsAgree(artist, left) || !fromArtist)) {
      artist = artistsAgree(artist, left) ? artist : left
      name = right
    }
  }
  return artist && name ? { artist, title: name, album } : null
}

interface Run {
  text: string
  page: string | null
}

/** The text runs of a line (`{runs: […]}`), each with the kind of page it links to. */
function runs(line: unknown, r: Recipe): Run[] {
  const list = dig(line, 'runs')
  if (!Array.isArray(list)) return []
  return list.map((run) => ({
    text: String(dig(run, ...r.runText) ?? ''),
    page: str(dig(run, 'navigationEndpoint', 'browseEndpoint', 'browseEndpointContextSupportedConfigs', 'browseEndpointContextMusicConfig', 'pageType'))
  }))
}

const joined = (list: Run[]): string => list.map((run) => run.text).join('').trim()

/** "Daft Punk • Discovery • 2001": the uploader (the runs before the first separator) and the album named. */
function byline(list: Run[], r: Recipe): { uploader: string; fromArtist: boolean; album: string | null } {
  const cut = list.findIndex((run) => run.text.trim() === r.separator)
  const first = cut < 0 ? list : list.slice(0, cut)
  return {
    uploader: joined(first),
    fromArtist: first.some((run) => run.page === ARTIST_PAGE),
    album: str(list.find((run) => run.page === ALBUM_PAGE)?.text)
  }
}

/** `next` for one video: the song it plays, or null when YouTube has no such video. */
export function parseYtSong(answer: unknown, videoId: string, r: Recipe): Found | null {
  const panels = listItems(answer, 'playlistPanelVideoRenderer')
  const panel = panels.find((p) => dig(p, 'videoId') === videoId) ?? panels[0]
  if (!panel) return null
  const line = byline(runs(dig(panel, 'longBylineText'), r), r)
  const song = youtubeSong(joined(runs(dig(panel, 'title'), r)), line.uploader, line.fromArtist, line.album)
  return song && { kind: 'song', song }
}

/** One list row (album or playlist page): title column, artist column, album column. */
function rowSong(row: Json, r: Recipe): Song | null {
  const column = (at: number): Run[] => runs(dig(row, 'flexColumns', at, 'musicResponsiveListItemFlexColumnRenderer', 'text'), r)
  const title = joined(runs({ runs: dig(row, ...r.titleRuns) }, r))
  const artist = column(1)
  const album = column(2).find((run) => run.page === ALBUM_PAGE)
  return youtubeSong(title, joined(artist), artist.some((run) => run.page === ARTIST_PAGE), str(album?.text))
}

export interface YtListPage {
  /** The playlist's name; null on a continuation page or an auto-made album list (no header). */
  name: string | null
  songs: Song[]
  /** Continuation token of the next 100 rows. */
  more: string | null
}

/** A playlist page (browse VL…) or one of its continuation pages. */
export function parseYtList(answer: unknown, r: Recipe): YtListPage {
  const header = listItems(answer, 'musicResponsiveHeaderRenderer')[0]
  const more = listItems(answer, 'continuationItemRenderer')
    .map((item) => str(dig(item, 'continuationEndpoint', 'continuationCommand', 'token')))
    .find(Boolean)
  return {
    name: str(joined(runs(dig(header, 'title'), r))) ?? str(dig(answer, 'microformat', 'microformatDataRenderer', 'title')),
    songs: listItems(answer, r.row).map((row) => rowSong(row, r)).filter((s): s is Song => s !== null),
    more: more ?? null
  }
}

/** An album page (browse MPREb_…): its header names the album and its artist. */
export function parseYtAlbum(answer: unknown, r: Recipe): Found | null {
  const header = listItems(answer, 'musicResponsiveHeaderRenderer')[0]
  const title = str(joined(runs(dig(header, 'title'), r)))
  const artist = str(joined(runs(dig(header, 'straplineTextOne'), r)))
  return title && artist ? { kind: 'album', artist: channelName(artist), title } : null
}

/** An album known by its list id (OLAK5uy_…): the page has no header, but each row names artist and album. */
export function parseYtAlbumList(answer: unknown, r: Recipe): Found | null {
  const first = parseYtList(answer, r).songs.find((song) => song.album)
  return first?.album ? { kind: 'album', artist: first.artist, title: first.album } : null
}

export interface YtAsk {
  http: PoliteClient
  recipes: Recipes
  /** Awaited before every request: YouTube is asked one request at a time, seconds apart. */
  pace(): Promise<void>
  now(): Date
}

/** True when YouTube refused the request itself (a 4xx other than a rate limit): the recipe asked wrongly. */
const refused = (status: number): boolean => status >= 400 && status < 500 && status !== 429

/** One innertube call; when a learned recipe is refused, the bundled one asks once more. */
async function post(ask: YtAsk, path: 'next' | 'browse', body: Json): Promise<{ answer: unknown; r: Recipe }> {
  const send = async (r: Recipe): Promise<{ status: number; answer: unknown }> => {
    await ask.pace()
    const yesterday = new Date(ask.now().getTime() - 86_400_000).toISOString().slice(0, 10).replaceAll('-', '')
    const client = Object.fromEntries(Object.entries(r.client).map(([key, value]) => [key, value.replaceAll('{yesterday}', yesterday)]))
    const res = await ask.http.request({
      url: `${r.endpoint}/${path}?prettyPrint=false`,
      method: 'POST',
      headers: { ...r.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ context: { client }, ...body })
    })
    if (res.status < 200 || res.status >= 300) return { status: res.status, answer: null }
    try {
      return { status: res.status, answer: JSON.parse(new TextDecoder().decode(res.body)) }
    } catch (error) {
      throw unreadable(new URL(r.endpoint).host, error)
    }
  }
  const current = ask.recipes.current()
  const first = await send(current)
  if (first.answer !== null) return { answer: first.answer, r: current }
  const bundled = ask.recipes.bundled()
  if (refused(first.status) && bundled.sequence !== current.sequence) {
    const again = await send(bundled)
    if (again.answer !== null) return { answer: again.answer, r: bundled }
  }
  if (first.status === 404) throw missing('YouTube Music: 404')
  throw new AppError('NETWORK', `HTTP ${first.status} from YouTube Music`)
}

export async function readYoutube(ask: YtAsk, kind: LinkKind, id: string): Promise<Found> {
  if (kind === 'song') {
    const { answer, r } = await post(ask, 'next', { videoId: id, isAudioOnly: true })
    const found = parseYtSong(answer, id, r)
    if (!found) throw missing(`YouTube video ${id}`)
    return found
  }
  if (kind === 'album') {
    // An album page id (MPREb_…) has a header; an album list id (OLAK5uy_…) only rows naming it.
    const page = id.startsWith('MPREb_')
    const { answer, r } = await post(ask, 'browse', { browseId: page ? id : `VL${id}` })
    const found = page ? parseYtAlbum(answer, r) : parseYtAlbumList(answer, r)
    if (!found) throw missing(`YouTube Music album ${id}`)
    return found
  }
  const { answer, r } = await post(ask, 'browse', { browseId: `VL${id}` })
  const page = parseYtList(answer, r)
  if (page.name === null && page.songs.length === 0) throw missing(`YouTube Music playlist ${id}`)
  const songs = [...page.songs]
  let more = page.more
  for (let n = 0; more && n < MAX_PAGES && songs.length < MAX_SONGS; n++) {
    const next = await post(ask, 'browse', { continuation: more })
    const rest = parseYtList(next.answer, next.r)
    if (rest.songs.length === 0) break
    songs.push(...rest.songs)
    more = rest.more
  }
  return { kind: 'playlist', name: page.name, songs: songs.slice(0, MAX_SONGS) }
}
