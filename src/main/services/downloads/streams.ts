// The tracks of a video file, read from what the shipped ffmpeg prints about its input (`ffmpeg -i file`, stderr):
// the app ships no ffprobe. Pure; SPEC › Keeping only some languages.
import { normalLanguage } from '@shared/tracks'
import type { MediaTrack, TrackKind } from '@shared/types'

export interface FileTracks {
  tracks: MediaTrack[]
  /** Length of the whole file in seconds; null when ffmpeg does not know it. */
  durationSeconds: number | null
}

const KINDS: Record<string, TrackKind> = { Video: 'video', Audio: 'audio', Subtitle: 'subtitle', Attachment: 'attachment', Data: 'data' }

//   Stream #0:1(jpn): Audio: aac, 44100 Hz, mono, fltp (default)
//   Stream #0:0[0x1](und): Video: h264 (avc1 / 0x31637661), … (default)
//   Stream #0:5: Attachment: ttf
const STREAM = /^\s*Stream #0:(\d+)(?:\[[^\]]*\])?(?:\(([^)]*)\))?: (Video|Audio|Subtitle|Attachment|Data): ([A-Za-z0-9_]+)?/
const DURATION = /^\s*Duration: (\d+):(\d{2}):(\d{2}(?:\.\d+)?)/
/** A track's own name: `title` in Matroska, `name` in mp4. */
const TITLE = /^\s+(?:title|name)\s*: (.*)$/
const CHAPTER = /^\s*Chapter #/
const SECOND_INPUT = /^\s*Input #[1-9]/
/** A sound track's channel layout, after its sample rate: "48000 Hz, 5.1(side)," or "44100 Hz, stereo,". */
const CHANNELS = /\d+ Hz, ([^,]+?)(?:,|$)/

/** Reads ffmpeg's description of input #0. Metadata titles belong to the stream described just above them. */
export function parseTracks(stderr: readonly string[]): FileTracks {
  const tracks: MediaTrack[] = []
  let durationSeconds: number | null = null
  let current: MediaTrack | null = null
  for (const line of stderr) {
    if (SECOND_INPUT.test(line)) break
    const stream = STREAM.exec(line)
    if (stream) {
      current = {
        index: Number(stream[1]),
        kind: KINDS[stream[3]!]!,
        language: normalLanguage(stream[2]),
        codec: stream[4] ?? 'none',
        title: null,
        channels: stream[3] === 'Audio' ? (CHANNELS.exec(line)?.[1]?.trim() ?? null) : null,
        default: line.includes('(default)'),
        forced: line.includes('(forced)')
      }
      tracks.push(current)
      continue
    }
    if (CHAPTER.test(line)) {
      current = null
      continue
    }
    const duration = DURATION.exec(line)
    if (duration) {
      durationSeconds = Number(duration[1]) * 3600 + Number(duration[2]) * 60 + Number(duration[3])
      continue
    }
    const title = current ? TITLE.exec(line) : null
    if (current && title) current.title = title[1]!.trim() || null
  }
  return { tracks, durationSeconds }
}
