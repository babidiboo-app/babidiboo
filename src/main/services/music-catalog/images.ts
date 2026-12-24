// Small pictures for the babi-img://music/… protocol source: album covers from the Cover Art
// Archive, artist photos from TheAudioDB, Fanart.tv (only with the user's own key) or Wikimedia
// Commons. Everything here is thumbnail size and kept one day; full-size cover art is fetched only
// at download time, by the download side.
import { isAppError } from '@shared/errors'
import type { MusicHttp } from './client'
import { AUDIODB, COVER_ART, FANART, MB, type MbArtist } from './musicbrainz'

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** Wikimedia Commons file name → 250 px thumbnail URL. */
const commonsThumb = (file: string) => `https://commons.wikimedia.org/wiki/Special:FilePath/${encodeURIComponent(file.replace(/ /g, '_'))}?width=250`

const isHttps = (url: unknown): url is string => typeof url === 'string' && url.startsWith('https://')

/**
 * An optional source that fails (offline, busy, refused key) just does not provide a picture. A
 * picture dropped because its page was left is not "none": it stops there, asks no other source and
 * is not answered as missing.
 */
async function tryOnce<T>(job: () => Promise<T | null>): Promise<T | null> {
  try {
    return await job()
  } catch (error) {
    if (isAppError(error) && error.code === 'CANCELLED') throw error
    return null
  }
}

/**
 * A small picture URL for an artist, or null. TheAudioDB first (artist photos made for this, found
 * by MusicBrainz id), then Fanart.tv when the user gave a key, then the photo MusicBrainz or
 * Wikidata links on Wikimedia Commons.
 */
export async function artistImage(http: MusicHttp, id: string, fanartKey: string | null): Promise<string | null> {
  const adb = await tryOnce(() => http.json<{ artists?: { strArtistThumb?: string | null }[] | null }>(`${AUDIODB}/artist-mb.php?i=${id}`))
  const thumb = adb?.artists?.[0]?.strArtistThumb
  if (isHttps(thumb)) return `${thumb}/small`

  if (fanartKey) {
    // The key is part of the address but never of the cache key.
    const fan = await tryOnce(() => http.json<{ artistthumb?: { url?: string }[] }>(`${FANART}/${id}?api_key=${encodeURIComponent(fanartKey)}`, { cacheKey: `GET ${FANART}/${id}` }))
    const url = fan?.artistthumb?.[0]?.url
    if (isHttps(url)) return url
  }

  // Same address the artist page asks for, so one cached answer serves both.
  const a = await tryOnce(() => http.json<MbArtist>(`${MB}/artist/${id}?fmt=json&inc=url-rels`))
  const links = a?.relations ?? []
  const commons = links.find((r) => r.type === 'image')?.url?.resource.match(/\/File:(.+)$/)?.[1]
  if (commons) return commonsThumb(decodeURIComponent(commons))

  const qid = links.find((r) => r.type === 'wikidata')?.url?.resource.match(/(Q\d+)$/)?.[1]
  if (!qid) return null
  const claims = await tryOnce(() => http.json<{ claims?: { P18?: { mainsnak: { datavalue?: { value: string } } }[] } }>(`https://www.wikidata.org/w/api.php?action=wbgetclaims&format=json&property=P18&entity=${qid}`))
  const file = claims?.claims?.P18?.[0]?.mainsnak.datavalue?.value
  return file ? commonsThumb(file) : null
}

export interface ImageSourceDeps {
  http: MusicHttp
  fanartKey: () => string | null
}

/**
 * Answers `cover/<release-group id>` and `artist/<artist id>`; null (→ 404, the screens show a grey
 * box) when there is no picture.
 */
export function createImageSource({ http, fanartKey }: ImageSourceDeps): (path: string) => Promise<Response | null> {
  async function fetchPicture(url: string): Promise<Response | null> {
    const answer = await http.get(url)
    if (answer.status !== 200 || answer.body.length === 0) return null
    return new Response(answer.body as ConstructorParameters<typeof Response>[0], { headers: { 'content-type': answer.type || 'image/jpeg', 'cache-control': 'max-age=86400' } })
  }
  return async (path) => {
    const [kind, id, ...rest] = path.split('/')
    if (rest.length > 0 || !id || !MBID.test(id)) return null
    if (kind === 'cover') return fetchPicture(`${COVER_ART}/release-group/${id}/front-250`)
    if (kind === 'artist') {
      const url = await artistImage(http, id, fanartKey())
      return url ? fetchPicture(url) : null
    }
    return null
  }
}
