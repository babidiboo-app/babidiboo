// Writing the details our search found (artist, album, title, track number, year, cover) into a
// fetched file, and getting the full-size cover (SPEC "Music — Auto setup").
import type { PoliteClient } from '../../http/polite'

export interface TrackTags {
  title: string
  artist: string
  album: string
  /** Position on its disc and how many tracks that disc has; null when not known. */
  track: number | null
  trackTotal: number | null
  disc: number | null
  discTotal: number | null
  /** Four-digit year, or null when the catalogue has none. */
  year: string | null
}

export interface FfmpegTagInput {
  input: string
  output: string
  /** Picture file, written as the cover; null = no cover. */
  cover: string | null
  tags: TrackTags
  /** What happens to the sound: copied untouched (default) or encoded as MP3 at this bit rate. */
  audio?: 'copy' | { mp3Kbps: number }
  /**
   * When no new cover is given, carry over the picture the file came with. Default: no picture.
   * Never any tag of the source: the output holds our details and nothing else (no uploader
   * comment, publisher, ripper or encoder name), whatever the source file carried.
   */
  keepPicture?: boolean
}

/** Tag names ffmpeg may show for the details `ffmpegTagArgs` writes (and their usual spellings). */
export const OWN_TAG_NAMES: ReadonlySet<string> = new Set([
  'title',
  'artist',
  'album',
  'album_artist',
  'albumartist',
  'track',
  'tracknumber',
  'disc',
  'discnumber',
  'date',
  'year'
])

/** Writes only our details into `output`: audio copied or encoded to MP3, cover attached when given. */
export function ffmpegTagArgs({ input, output, cover, tags, audio = 'copy', keepPicture = false }: FfmpegTagInput): string[] {
  const meta: [string, string][] = [
    ['title', tags.title],
    ['artist', tags.artist],
    ['album_artist', tags.artist],
    ['album', tags.album]
  ]
  if (tags.track !== null) meta.push(['track', tags.trackTotal === null ? String(tags.track) : `${tags.track}/${tags.trackTotal}`])
  if (tags.disc !== null && (tags.discTotal ?? 0) > 1) meta.push(['disc', `${tags.disc}/${tags.discTotal}`])
  if (tags.year) meta.push(['date', tags.year])
  const toMp3 = output.toLowerCase().endsWith('.mp3')
  return [
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-i',
    input,
    ...(cover ? ['-i', cover] : []),
    '-map',
    '0:a:0',
    ...(cover ? ['-map', '1:v:0', '-disposition:v:0', 'attached_pic'] : keepPicture ? ['-map', '0:v:0?'] : []),
    ...(audio === 'copy' ? ['-c', 'copy'] : ['-c:a', 'libmp3lame', '-b:a', `${audio.mp3Kbps}k`, '-c:v', 'copy']),
    ...(toMp3 ? ['-id3v2_version', '3', ...(cover ? ['-metadata:s:v:0', 'comment=Cover (front)'] : [])] : []),
    // Every tag of the source stays behind; "bitexact" also stops ffmpeg adding its own "encoder" tag.
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-fflags',
    '+bitexact',
    ...meta.flatMap(([key, value]) => ['-metadata', `${key}=${value}`]),
    output
  ]
}

/** Picture format from the first bytes; null when it is not a picture we can embed. */
export function pictureExtension(bytes: Uint8Array): 'jpg' | 'png' | null {
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png'
  return null
}

/**
 * The album's full-size front cover from the Cover Art Archive (never kept by the browsing cache).
 * null when the archive has none or sends something that is not a picture: the file is then
 * tagged without a cover.
 */
export async function fetchFullCover(
  http: PoliteClient,
  albumId: string
): Promise<{ bytes: Uint8Array; extension: 'jpg' | 'png' } | null> {
  const response = await http.request({ url: `https://coverartarchive.org/release-group/${encodeURIComponent(albumId)}/front` })
  if (response.status < 200 || response.status >= 300) return null
  const extension = pictureExtension(response.body)
  return extension ? { bytes: response.body, extension } : null
}
