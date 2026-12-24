// Copies whose video timestamps are broken (SPEC › Copies with broken timestamps).
//
// Some files carry video packets whose presentation timestamps collapse: runs of frames share one timestamp
// (a copy of Baron Noir S01E01: 1500 HEVC packets in a minute, about 280 distinct times). Every player judders on
// them and a remux cannot fix it, since the timestamps are wrong in the file itself. The check reads the packet
// timestamps of the first minute (the shipped ffmpeg's `framecrc` muxer over a stream copy: no decode), and the
// fix re-encodes the picture from its decoded frames, numbered afresh at the file's own frame rate.
import type { RunProcess } from '../audio/process'

/** A gap between two consecutive timestamps (display order) below this share of the average frame time is "collapsed". */
export const COLLAPSED_GAP_FRACTION = 0.25
/** A file is broken when at least this share of its frame gaps are collapsed. Healthy files (B-frames, VFR) have none. */
export const DAMAGED_COLLAPSED_RATIO = 0.02
/** Below this many timestamped packets there is too little to judge. */
export const MIN_PACKETS = 50
/** Seconds read from the start of the file. */
export const HEAD_SECONDS = 60
/** Bytes of a copy fetched before the full download to check it: enough for a minute of most 1080p copies. */
export const PEEK_BYTES = 64 * 1024 * 1024

export interface TimestampHealth {
  damaged: boolean
  /** Timestamped video packets looked at. */
  packets: number
  /** Gaps shorter than COLLAPSED_GAP_FRACTION of the average frame time. */
  collapsedGaps: number
  /** Gaps judged (packets - 1), 0 when there were too few packets to judge. */
  gaps: number
}

/**
 * Pure verdict over the video packet timestamps (seconds) of one contiguous stretch. Packet order does not
 * matter: B-frame reordering only changes order and VFR only changes gap lengths; neither collapses gaps.
 */
export function assessTimestamps(ptsSeconds: readonly number[]): TimestampHealth {
  const sorted = ptsSeconds.filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  const packets = sorted.length
  if (packets < MIN_PACKETS) return { damaged: false, packets, collapsedGaps: 0, gaps: 0 }
  const gaps = packets - 1
  const averageFrame = (sorted[packets - 1]! - sorted[0]!) / gaps
  // Every packet on one timestamp: as broken as it gets.
  if (!(averageFrame > 0)) return { damaged: true, packets, collapsedGaps: gaps, gaps }
  const floor = averageFrame * COLLAPSED_GAP_FRACTION
  let collapsedGaps = 0
  for (let index = 1; index < packets; index += 1) if (sorted[index]! - sorted[index - 1]! < floor) collapsedGaps += 1
  return { damaged: collapsedGaps / gaps >= DAMAGED_COLLAPSED_RATIO, packets, collapsedGaps, gaps }
}

//   #tb 0: 1/1000
//   0,        -40,        120,       40,      661, 0x74ec4ace, F=0x0
const TIME_BASE = /^#tb 0: (\d+)\/(\d+)/
const PACKET = /^0,\s*-?\d+,\s*(-?\d+),/

/** Presentation times in seconds of the packets `ffmpeg -map 0:v:0 -c copy -f framecrc -` printed (stdout). */
export function parseFramecrc(lines: readonly string[]): number[] {
  let num = 0
  let den = 0
  const pts: number[] = []
  for (const line of lines) {
    const tb = TIME_BASE.exec(line)
    if (tb) {
      num = Number(tb[1])
      den = Number(tb[2])
      continue
    }
    const packet = den > 0 ? PACKET.exec(line) : null
    // ffmpeg prints a packet without a timestamp as the lowest 64-bit number: dropped.
    if (packet && packet[1]!.length < 19) pts.push((Number(packet[1]) * num) / den)
  }
  return pts
}

//   Stream #0:0: Video: hevc (Main 10), none(tv), 1920x960, SAR 1:1 DAR 2:1, 25 fps, 25 tbr, 1k tbn (default)
const VIDEO = /^\s*Stream #0:\d+.*: Video: /
const FPS = /, (\d+(?:\.\d+)?)(k?) fps/
const TBR = /, (\d+(?:\.\d+)?)(k?) tbr/

/** The first video stream's frame rate from `ffmpeg -i file` (stderr); its `tbr` when no fps is given. Null when unknown. */
export function parseFrameRate(stderr: readonly string[]): number | null {
  const line = stderr.find((l) => VIDEO.test(l))
  const match = line ? (FPS.exec(line) ?? TBR.exec(line)) : null
  if (!match) return null
  const rate = Number(match[1]) * (match[2] ? 1000 : 1)
  return rate > 0 ? rate : null
}

/** NTSC rates (k·1000/1001) that ffmpeg prints rounded. */
const NTSC_BASES = [24, 30, 48, 60, 120]

/**
 * The exact rate ffmpeg numbers frames at: an NTSC rate is restored to its fraction (23.98 → 24000/1001), since
 * the rounding would put the picture 0.3 s off its sound by the end of a two-hour film.
 */
export function frameRateArg(rate: number): string {
  const ntsc = NTSC_BASES.find((base) => Math.abs(rate - (base * 1000) / 1001) < 0.006)
  return ntsc ? `${ntsc * 1000}/1001` : String(rate)
}

/**
 * ffmpeg args that re-encode the picture from its decoded frames with fresh timestamps: the input `-r` makes
 * ffmpeg drop the file's timestamps and number frame N at N / rate, `-fps_mode passthrough` keeps every frame.
 * x264 at veryfast, crf 18, a keyframe every 4 s, 8-bit 4:2:0. Goes before / after `-i`. Every option
 * names the first video stream only (the one checked, first in `-map 0` order): cover art stays a picture (an
 * MP4 cannot hold a second H.264 stream as its cover, and ffmpeg then writes nothing).
 */
export function reencodeArgs(rate: number): { input: string[]; output: string[] } {
  const keyframes = String(Math.max(1, Math.round(rate * 4)))
  return {
    input: ['-r:v:0', frameRateArg(rate)],
    output: [
      '-fps_mode:v:0', 'passthrough',
      '-c:v:0', 'libx264', '-preset:v:0', 'veryfast', '-crf:v:0', '18',
      '-g:v:0', keyframes, '-keyint_min:v:0', keyframes, '-sc_threshold:v:0', '0',
      '-profile:v:0', 'high', '-pix_fmt:v:0', 'yuv420p'
    ]
  }
}

export interface ReadTimestampsOptions {
  run: RunProcess
  ffmpeg: string
  signal?: AbortSignal
}

/**
 * Reads the first HEAD_SECONDS of a file's first video track and judges them. A file ffmpeg cannot open (an MP4
 * whose index sits at its end, cut short by the peek) or with too few packets is never judged broken.
 */
export async function readTimestampHealth(path: string, options: ReadTimestampsOptions): Promise<TimestampHealth> {
  const lines: string[] = []
  const args = ['-hide_banner', '-nostdin', '-v', 'error', '-i', path, '-map', '0:v:0', '-c', 'copy', '-t', String(HEAD_SECONDS), '-f', 'framecrc', '-']
  // A file cut short ends with an error after its packets were printed: the packets still count.
  await options.run({ command: options.ffmpeg, args, onStdoutLine: (line) => lines.push(line), signal: options.signal })
  return assessTimestamps(parseFramecrc(lines))
}
