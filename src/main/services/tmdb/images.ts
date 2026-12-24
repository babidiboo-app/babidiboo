// babi-img://tmdb/<size>/<file> → https://image.tmdb.org/t/p/<size>/<file>, kept on disk.
// A TMDB picture path never changes its content (a new poster gets a new file name), so a month is a
// long but safe time to keep one.
import { join } from 'node:path'
import { createCachedImageSource, type ImageSource } from '../../app/protocol'
import type { ServiceDeps } from '../deps'

const IMAGE_HOST = 'https://image.tmdb.org/t/p'
const MONTH_MS = 30 * 24 * 60 * 60 * 1000
const SIZE = /^(w\d{2,4}|h\d{2,4}|original)$/
const FILE = /^[A-Za-z0-9_-]{5,64}\.(jpg|jpeg|png|webp)$/

/** Only picture sizes and file names TMDB really uses reach the network; anything else is a 404. */
export function tmdbImageUrl(path: string): string | null {
  const parts = path.split('/')
  if (parts.length !== 2 || !SIZE.test(parts[0]!) || !FILE.test(parts[1]!)) return null
  return `${IMAGE_HOST}/${parts[0]}/${parts[1]}`
}

export function createTmdbImageSource(deps: Pick<ServiceDeps, 'http' | 'paths'>): ImageSource {
  return createCachedImageSource({
    http: deps.http,
    dir: join(deps.paths.userData, 'cache', 'images', 'tmdb'),
    resolve: tmdbImageUrl,
    ttlMs: MONTH_MS
  })
}
