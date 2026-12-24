// What a music file holds today, and what to do about it (SPEC "Music — Auto setup"):
//   - lossless (FLAC and friends) and the user did not allow lossless → MP3 320 kbps with our details;
//   - otherwise, a file that holds exactly our details (nothing else) and a cover is left as it is;
//   - otherwise our details and the full-size cover are written into a copy of it, the rest of its tags dropped.
// Pure functions: reading ffmpeg's text output, comparing details, choosing the action.
import { extname } from 'node:path'
import { OWN_TAG_NAMES, type TrackTags } from './tagging'

export interface AudioProbe {
  /** ffmpeg's name of the first audio stream's codec ("flac", "mp3", "aac" …); null when none was found. */
  codec: string | null
  /** The file carries a picture (an attached cover). */
  hasCover: boolean
  /** Global tags, keys in lower case. */
  tags: Record<string, string>
}

/** The tags section of `ffmpeg -i file -f ffmetadata -` (stdout): "key=value" lines before the first [SECTION]. */
export function parseFfmetadata(lines: readonly string[]): Record<string, string> {
  const tags: Record<string, string> = {}
  for (const line of lines) {
    if (line.startsWith(';') || line.trim() === '') continue
    if (line.startsWith('[')) break
    let eq = -1
    for (let i = 0; i < line.length; i++) {
      if (line[i] === '\\') i++
      else if (line[i] === '=') {
        eq = i
        break
      }
    }
    if (eq < 1) continue
    const unescape = (text: string): string => text.replace(/\\(.)/g, '$1')
    tags[unescape(line.slice(0, eq)).toLowerCase()] = unescape(line.slice(eq + 1))
  }
  return tags
}

const AUDIO_STREAM = /Stream #\d+:\d+[^:]*: Audio: ([a-z0-9_]+)/
const COVER_STREAM = /Stream #\d+:\d+[^:]*: Video: .*\(attached pic\)/

/** Codec and cover from ffmpeg's banner (stderr), tags from the metadata dump (stdout). */
export function parseProbe(stdout: readonly string[], stderr: readonly string[]): AudioProbe {
  let codec: string | null = null
  let hasCover = false
  for (const line of stderr) {
    if (codec === null) codec = AUDIO_STREAM.exec(line)?.[1] ?? null
    if (COVER_STREAM.test(line)) hasCover = true
  }
  return { codec, hasCover, tags: parseFfmetadata(stdout) }
}

/** Codecs that keep every bit of the recording. */
export function isLosslessCodec(codec: string | null): boolean {
  return codec !== null && (['flac', 'alac', 'ape', 'wavpack', 'tta', 'tak', 'wmalossless'].includes(codec) || codec.startsWith('pcm_'))
}

/** Containers we can write text tags into (ogg and opus without a cover: ffmpeg cannot attach one there). */
const TAGGABLE: Record<string, true> = { '.mp3': true, '.m4a': true, '.mp4': true, '.flac': true, '.ogg': true, '.opus': true }
const COVER_CAPABLE: Record<string, true> = { '.mp3': true, '.m4a': true, '.mp4': true, '.flac': true }

export const canTag = (path: string): boolean => TAGGABLE[extname(path).toLowerCase()] === true
export const canHoldCover = (path: string): boolean => COVER_CAPABLE[extname(path).toLowerCase()] === true

const normal = (text: string | undefined): string => (text ?? '').normalize('NFC').toLowerCase().replace(/\s+/g, ' ').trim()

/** "3", "3/12" or " 03 " → 3; null when there is no number. */
function trackOf(text: string | undefined): number | null {
  const match = /^\s*(\d+)/.exec(text ?? '')
  return match ? Number(match[1]) : null
}

/** Does the file already hold the details we would write? A detail we do not have never counts against it. */
export function holdsSameDetails(tags: Record<string, string>, wanted: TrackTags): boolean {
  if (normal(tags.title) !== normal(wanted.title)) return false
  if (normal(tags.album) !== normal(wanted.album)) return false
  const artist = normal(wanted.artist)
  if (normal(tags.artist) !== artist && normal(tags.album_artist ?? tags.albumartist) !== artist) return false
  if (wanted.track !== null && trackOf(tags.track ?? tags.tracknumber) !== wanted.track) return false
  if (wanted.year) {
    const year = /^\d{4}/.exec((tags.date ?? tags.year ?? '').trim())?.[0]
    if (year !== wanted.year) return false
  }
  return true
}

/** The file holds a tag we never write (uploader comment, publisher, ripper, encoder, tracker name …). */
export function hasForeignTags(tags: Record<string, string>): boolean {
  return Object.keys(tags).some((name) => !OWN_TAG_NAMES.has(name))
}

export type AudioAction = 'convert' | 'tag' | 'keep'

export interface DecisionInput {
  /** The file as it is today. */
  path: string
  probe: AudioProbe
  wanted: TrackTags
  /** A full-size cover could be fetched for the album. */
  coverAvailable: boolean
  /** Settings → Music → Allow lossless (FLAC). */
  allowLossless: boolean
}

/** What to do with a fetched torrent / debrid file before it is placed in the music folder. */
export function decideAction({ path, probe, wanted, coverAvailable, allowLossless }: DecisionInput): AudioAction {
  if (probe.codec === null) return 'keep' // not something we can read: leave it alone
  if (isLosslessCodec(probe.codec) && !allowLossless) return 'convert'
  if (!canTag(path)) return 'keep'
  const coverMissing = coverAvailable && canHoldCover(path) && !probe.hasCover
  // A file with someone else's tags is rewritten (into a separate file: the source is never touched) so
  // that the library only holds our details.
  return holdsSameDetails(probe.tags, wanted) && !hasForeignTags(probe.tags) && !coverMissing ? 'keep' : 'tag'
}
