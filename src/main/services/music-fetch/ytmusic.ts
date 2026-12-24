// Looking up tracks on YouTube Music: song search and one album page. No account, no key: the same
// public web endpoints the music.youtube.com site calls (what ytmusicapi uses). How to ask and where
// each field sits come from the search recipe (recipe.ts), which updates without an app release.
// Answers are read defensively: a shape we do not recognise yields no candidates, never a crash.
// When a learned recipe reads nothing from an answer, or YouTube refuses its request, the bundled
// recipe gets the same answer (or one more request), so a bad recipe does no worse than the release.
import { AppError } from '@shared/errors'
import type { PoliteClient } from '../../http/polite'
import { parseClock, type Candidate } from './matching'
import type { JsonPath, Recipe } from './recipe'

export interface AlbumHit {
  browseId: string
  title: string
  /** "Album", "EP", "Single". */
  type: string
  artist: string
}

type Json = Record<string, unknown>
const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Every row of an answer (the recipe's row key, wherever it sits), in page order. */
export function listItems(root: unknown, rowKey: string): Json[] {
  const found: Json[] = []
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(visit)
    if (!isObject(node)) return
    for (const [key, value] of Object.entries(node)) {
      if (key === rowKey && isObject(value)) found.push(value)
      else visit(value)
    }
  }
  visit(root)
  return found
}

const dig = (node: unknown, path: JsonPath): unknown =>
  path.reduce<unknown>((at, key) => (Array.isArray(at) ? at[key as number] : isObject(at) ? at[key as string] : undefined), node)

function runsOf(item: Json, path: JsonPath, r: Recipe): string[] {
  const runs = dig(item, path)
  return Array.isArray(runs) ? runs.map((run) => String(dig(run, r.runText) ?? '')) : []
}

/** Splits "Artist • Album • 3:08" (runs, with separator runs between) into its parts. */
function groupsOf(runs: string[], r: Recipe): string[] {
  const groups: string[] = ['']
  for (const run of runs) {
    if (run.trim() === r.separator) groups.push('')
    else groups[groups.length - 1] += run
  }
  return groups.map((group) => group.trim())
}

function videoIdOf(item: Json, r: Recipe): string | null {
  for (const path of r.videoId) {
    const id = dig(item, path)
    if (typeof id === 'string' && id !== '') return id
  }
  return null
}

/** Result list of a songs-only search. */
export function parseSongSearch(answer: unknown, r: Recipe): Candidate[] {
  const out: Candidate[] = []
  for (const item of listItems(answer, r.row)) {
    const videoId = videoIdOf(item, r)
    const title = runsOf(item, r.titleRuns, r).join('').trim()
    if (!videoId || !title) continue
    const groups = groupsOf(runsOf(item, r.subtitleRuns, r), r)
    if (r.kindLabels.includes(groups[0] ?? '')) groups.shift()
    const isSong = dig(item, r.videoType) === r.officialAudio
    const last = groups.length > 1 ? parseClock(groups[groups.length - 1] ?? '') : null
    out.push({
      videoId,
      title,
      artist: groups[0] ?? '',
      // Official audio rows read "Artist • Album • length"; video rows "Artist • views • length".
      album: isSong && groups.length >= 3 ? (groups[1] ?? null) : null,
      durationSeconds: last,
      isSong
    })
  }
  return out
}

/** Result list of an albums-only search. */
export function parseAlbumSearch(answer: unknown, r: Recipe): AlbumHit[] {
  const out: AlbumHit[] = []
  for (const item of listItems(answer, r.row)) {
    const browseId = dig(item, r.albumId)
    const title = runsOf(item, r.titleRuns, r).join('').trim()
    if (typeof browseId !== 'string' || !browseId.startsWith(r.albumIdPrefix) || !title) continue
    const [type = '', artist = ''] = groupsOf(runsOf(item, r.subtitleRuns, r), r)
    out.push({ browseId, title, type, artist })
  }
  return out
}

/** The tracks of an album page, in album order. Tracks YouTube greys out (no video) are left out. */
export function parseAlbumPage(answer: unknown, r: Recipe): Candidate[] {
  const out: Candidate[] = []
  for (const item of listItems(answer, r.row)) {
    const videoId = videoIdOf(item, r)
    const title = runsOf(item, r.titleRuns, r).join('').trim()
    if (!videoId || !title) continue
    const length = dig(item, r.trackLength)
    out.push({
      videoId,
      title,
      artist: '',
      album: null,
      durationSeconds: typeof length === 'string' ? parseClock(length) : null,
      isSong: dig(item, r.videoType) === r.officialAudio
    })
  }
  return out
}

export interface YtMusicApi {
  searchSongs(query: string): Promise<Candidate[]>
  searchAlbums(query: string): Promise<AlbumHit[]>
  albumTracks(browseId: string): Promise<Candidate[]>
}

/** The recipe in use and the one this release carries (recipe.ts RecipeBook). */
export interface Recipes {
  current(): Recipe
  bundled(): Recipe
}

/** What one call sends: the path, the body without its context, and how its answer is read. */
interface Ask<T> {
  path: 'search' | 'browse'
  body: (r: Recipe) => Json
  parse: (answer: unknown, r: Recipe) => T[]
}

/** True when YouTube refused the request itself (a 4xx other than a rate limit): the recipe asked wrongly. */
const refused = (status: number): boolean => status >= 400 && status < 500 && status !== 429

/**
 * `pace` is awaited before every request (the shared ~6 s spacing). `now` dates the client version
 * the site expects (`{yesterday}` in the recipe: "1.<yesterday>.01.00", as ytmusicapi sends).
 */
export function createYtMusicApi(http: PoliteClient, pace: () => Promise<void>, now: () => Date, recipes: Recipes): YtMusicApi {
  async function post(r: Recipe, path: string, body: Json): Promise<{ status: number; answer: unknown }> {
    await pace()
    const yesterday = new Date(now().getTime() - 86_400_000).toISOString().slice(0, 10).replaceAll('-', '')
    const client = Object.fromEntries(Object.entries(r.client).map(([key, value]) => [key, value.replaceAll('{yesterday}', yesterday)]))
    const url = `${r.endpoint}/${path}?prettyPrint=false`
    const res = await http.request({
      url,
      method: 'POST',
      headers: { ...r.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ context: { client }, ...body })
    })
    if (res.status < 200 || res.status >= 300) return { status: res.status, answer: null }
    try {
      return { status: res.status, answer: JSON.parse(new TextDecoder().decode(res.body)) }
    } catch (error) {
      throw new AppError('NETWORK', `Unreadable answer from ${new URL(url).host}`, { cause: error })
    }
  }

  async function ask<T>({ path, body, parse }: Ask<T>): Promise<T[]> {
    const current = recipes.current()
    const bundled = recipes.bundled()
    const fallback = current.sequence !== bundled.sequence
    const first = await post(current, path, body(current))
    if (first.answer !== null) {
      const found = parse(first.answer, current)
      return found.length > 0 || !fallback ? found : parse(first.answer, bundled)
    }
    if (fallback && refused(first.status)) {
      const again = await post(bundled, path, body(bundled))
      if (again.answer !== null) return parse(again.answer, bundled)
    }
    throw new AppError('NETWORK', `HTTP ${first.status} from YouTube Music`)
  }

  return {
    searchSongs: (query) => ask({ path: 'search', body: (r) => ({ query, params: r.songsParams }), parse: parseSongSearch }),
    searchAlbums: (query) => ask({ path: 'search', body: (r) => ({ query, params: r.albumsParams }), parse: parseAlbumSearch }),
    albumTracks: (browseId) => ask({ path: 'browse', body: () => ({ browseId }), parse: parseAlbumPage })
  }
}
