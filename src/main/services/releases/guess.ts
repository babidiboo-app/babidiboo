// SPEC › Quality for Auto › Guessing the video format. Most HEVC copies say so in their name, many
// H.264 copies say nothing. For a copy that says nothing we look at how much room each minute of
// picture takes: the same picture needs about a third of the space in HEVC. A guess is never a
// fact: it only helps order the list, and Auto never takes a guessed copy for an "only" profile
// without asking (rank.ts, grab).
// SPEC › Music — Auto setup › Working out the format does the same for music, from the size and the length.
import type { MusicGuess, Resolution } from '@shared/types'
import type { ParsedTitle } from './types'

export type GuessConfidence = 'high' | 'medium'

export interface CodecGuess {
  codec: 'hevc' | 'h264'
  confidence: GuessConfidence
}

const MB = 1_000_000

/**
 * MB per minute at 1080p (our reading of typical releases: x265 1080p about 12–20, WEB-DL/BluRay x264 1080p about 35–80);
 * the other resolutions scale from it by the ratio of SPEC's size limits (12:25:60:180).
 */
const AT_1080 = {
  /** Up to this, the copy is HEVC; up to `hevcSure` it is clearly so. */
  hevcMax: 20,
  hevcSure: 14,
  /** From this, the copy is H.264; from `h264Sure` it is clearly so. */
  h264Min: 35,
  h264Sure: 50,
  /** A copy that carries an HEVC hint is HEVC up to here (H.264 copies between `hevcMax` and `h264Min` exist, so size alone does not decide there). */
  hintMax: 28
}

const SCALE: Record<Resolution, number> = { '480p': 0.2, '720p': 0.42, '1080p': 1, '2160p': 3 }

/** Groups that put out HEVC copies without always saying so in the name. */
const HEVC_GROUPS = new Set(['psa', 'megusta', 'joy', 'ion265'])

/** True when the name carries something that almost only HEVC copies carry: HDR, 10-bit, a group of HEVC releases. */
export function hevcHint(parsed: ParsedTitle, rawName: string): boolean {
  if ((parsed.hdr?.length ?? 0) > 0) return true
  if (/\b10[-. ]?bit\b/i.test(rawName)) return true
  return parsed.group !== undefined && HEVC_GROUPS.has(parsed.group.toLowerCase())
}

interface Facts {
  parsed: ParsedTitle
  rawName: string
  resolution: Resolution | undefined
  /** Size of one episode (the whole file for a movie); null when unknown. */
  perEpisodeBytes: number | null
  /** One episode's runtime, or the movie's; null when unknown. */
  runtimeMinutes: number | null
}

/** null = cannot tell: the name states a format, there is no way to measure, or the size sits in between. */
export function guessCodec({ parsed, rawName, resolution, perEpisodeBytes, runtimeMinutes }: Facts): CodecGuess | null {
  if (parsed.codec) return null
  const hint = hevcHint(parsed, rawName)
  const measurable = resolution !== undefined && perEpisodeBytes !== null && perEpisodeBytes > 0 && runtimeMinutes !== null && runtimeMinutes > 0
  if (!measurable) return hint ? { codec: 'hevc', confidence: 'medium' } : null

  const perMinute = perEpisodeBytes / MB / runtimeMinutes
  const k = SCALE[resolution]
  if (perMinute >= AT_1080.h264Min * k) {
    // A hint against a size that big: they disagree, so we say nothing.
    if (hint) return null
    return { codec: 'h264', confidence: perMinute >= AT_1080.h264Sure * k ? 'high' : 'medium' }
  }
  if (perMinute <= AT_1080.hevcMax * k) {
    const sure = perMinute <= AT_1080.hevcSure * k || hint
    return { codec: 'hevc', confidence: sure ? 'high' : 'medium' }
  }
  // In between, only a hint can tell.
  return hint && perMinute <= AT_1080.hintMax * k ? { codec: 'hevc', confidence: 'medium' } : null
}

/**
 * Average kbps each music format takes, `from` included and `to` not. The gaps are on purpose: under 190 is below the
 * 192 floor, 360 to 500 is a rate no usual copy has, and above 1200 it is WAV, better than CD sound, or more music than we thought.
 */
const MUSIC_BANDS: readonly { guess: MusicGuess; from: number; to: number }[] = [
  // MP3 192 and 256, V0 (about 245), AAC 256.
  { guess: 'lossy', from: 190, to: 300 },
  // MP3 320 is constant; tags and a cover add a little on top.
  { guess: 'mp3_320', from: 300, to: 360 },
  // CD sound is 1411 before FLAC packs it to between 40% and 80% of that.
  { guess: 'flac', from: 500, to: 1200 }
]

/** null = cannot tell: the name states a format or a picture, the size or the length is unknown, or no usual format has that rate. */
export function guessMusic({ parsed, sizeBytes, seconds }: { parsed: ParsedTitle; sizeBytes: number | null; seconds: number | null }): MusicGuess | null {
  if (parsed.audioFormat || parsed.resolution || parsed.codec) return null
  if (!sizeBytes || !seconds) return null
  const kbps = (sizeBytes * 8) / 1000 / seconds
  return MUSIC_BANDS.find((b) => kbps >= b.from && kbps < b.to)?.guess ?? null
}
