// Which file of the remote torrent each wanted item is. The matching is the torrent route's
// (matchFiles: episode numbers in the names, "Season 2" folders, samples and extras left out), so
// a pack gives exactly the files that were asked for. An episode is never "the biggest file".
import { extname } from 'node:path'
import { MethodFailure, type JobItem } from '../downloads/types'
import { avoidDeviceName } from '../files'
import { matchFiles, missingFailure } from '../torrent/select'
import type { RemoteFile } from './provider'

const MEDIA = new Set([
  '.mkv', '.mp4', '.avi', '.m4v', '.mov', '.wmv', '.ts', '.m2ts', '.webm', '.mpg', '.mpeg', '.iso',
  '.flac', '.mp3', '.m4a', '.aac', '.ogg', '.opus', '.wav', '.wma', '.alac', '.ape', '.wv'
])
const SAMPLE = /(^|[\\/._ -])sample([\\/._ -]|$)/i

/**
 * The lone media file a release of exactly one thing holds, never anything else: hacked sites list films that are
 * an archive with a program inside. A song takes it only when the copy holds a single media file: in an album or a
 * discography, the biggest file is some other song.
 */
function biggest<F extends RemoteFile>(files: readonly F[], kind: JobItem['kind']): F | undefined {
  const real = files.filter((f) => MEDIA.has(extname(f.path).toLowerCase()) && !SAMPLE.test(f.path))
  if (kind === 'song' && real.length !== 1) return undefined
  return real.reduce<F | undefined>((best, f) => (best === undefined || f.bytes > best.bytes ? f : best), undefined)
}

/**
 * itemId → its file, or every file of an audiobook in order. Throws MethodFailure('noSource') when an index is not in the torrent or when no
 * file belongs to an item; the message names those items only. The one exception: a lone movie or
 * song no name matched takes the biggest media file (an odd release of exactly that one thing; a song only
 * from a copy holding that one media file).
 */
export function assignFiles<F extends RemoteFile>(items: readonly JobItem[], files: readonly F[]): Map<number, F[]> {
  for (const item of items)
    if (item.fileIndex !== null && !files.some((f) => f.index === item.fileIndex))
      throw new MethodFailure('noSource', `The torrent has no file number ${item.fileIndex}`)

  const byIndex = new Map(files.map((f) => [f.index, f]))
  const { matched, parts, missing } = matchFiles(
    files.map((f) => ({ index: f.index, relativePath: f.path, size: f.bytes })),
    [...items]
  )
  const out = new Map<number, F[]>()
  for (const [itemId, index] of matched) out.set(itemId, (parts.get(itemId) ?? [index]).map((i) => byIndex.get(i)!))

  const unmatched = missing.filter((item) => {
    const file = item.kind !== 'episode' && item.kind !== 'book' && items.length === 1 ? biggest(files, item.kind) : undefined
    if (file) out.set(item.itemId, [file])
    return !file
  })
  if (unmatched.length > 0) throw missingFailure(unmatched)
  return out
}

/** A path inside the torrent made safe to join under the job folder: no '..', no separators in names, no Windows device names. */
export function safeRelativePath(path: string): string {
  const parts = path
    .split(/[\\/]+/)
    .map((part) => part.replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/[. ]+$/, ''))
    .filter((part) => part !== '' && part !== '.' && part !== '..')
    .map(avoidDeviceName)
  return parts.length ? parts.join('/') : 'file'
}
