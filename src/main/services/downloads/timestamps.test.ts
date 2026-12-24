import { describe, expect, it } from 'vitest'
import { assessTimestamps, frameRateArg, parseFramecrc, parseFrameRate, readTimestampHealth, reencodeArgs } from './timestamps'
import type { RunProcess } from '../audio/process'

const frames = (count: number, at: (i: number) => number): number[] => Array.from({ length: count }, (_, i) => at(i))

describe('assessTimestamps', () => {
  it('passes a steady 25 fps stretch given in decode order with B-frames', () => {
    // I P B B P B B …: display times out of order, never equal.
    const decodeOrder = frames(1500, (i) => (i % 3 === 0 ? i + 2 : i - 1) * 0.04)
    expect(assessTimestamps(decodeOrder)).toMatchObject({ damaged: false, collapsedGaps: 0, gaps: 1499 })
  })

  it('passes variable frame rate', () => {
    const vfr = frames(600, (i) => (i < 300 ? i / 24 : 300 / 24 + (i - 300) / 60))
    expect(assessTimestamps(vfr).damaged).toBe(false)
  })

  it('flags runs of frames sharing one timestamp (the Baron Noir defect)', () => {
    // 1500 packets on about 280 distinct times, as a copy of Baron Noir S01E01.
    const collapsed = frames(1500, (i) => Math.floor(i / 5.36) * 0.2)
    const health = assessTimestamps(collapsed)
    expect(health.damaged).toBe(true)
    expect(health.collapsedGaps).toBeGreaterThan(1000)
  })

  it('flags a stretch at exactly 2 % collapsed gaps, not just under', () => {
    // Every Nth frame on its neighbour's time: with N = 50, 20 of 1000 gaps collapse (the next gap doubles, never collapses).
    const [atTwo, under] = [50, 51].map((n) => assessTimestamps(frames(1001, (i) => (i % n === 0 && i > 0 ? i - 1 : i) * 0.04)))
    expect(atTwo!.damaged).toBe(true)
    expect(under!.damaged).toBe(false)
  })

  it('never judges fewer than 50 packets, even all on one time', () => {
    expect(assessTimestamps(frames(49, () => 0))).toEqual({ damaged: false, packets: 49, collapsedGaps: 0, gaps: 0 })
  })

  it('flags every packet on one timestamp', () => {
    expect(assessTimestamps(frames(60, () => 3)).damaged).toBe(true)
  })
})

describe('parseFramecrc', () => {
  it('reads presentation times in the stream time base and drops packets without one', () => {
    const lines = [
      '#extradata 0:       46, 0x32d00e4d',
      '#tb 0: 1/90000',
      '#media_type 0: video',
      '0,      -3600,          0,     3600,     3651, 0x529cb977',
      '0,          0,       7200,     3600,      661, 0x74ec4ace, F=0x0',
      '0,       3600, -9223372036854775808,     3600,       39, 0x1d6f0f95, F=0x0'
    ]
    expect(parseFramecrc(lines)).toEqual([0, 0.08])
  })

  it('reads nothing before the time base', () => {
    expect(parseFramecrc(['0, 0, 40, 40, 1, 0x0'])).toEqual([])
  })
})

describe('parseFrameRate', () => {
  const printed = (video: string) => [
    "Input #0, matroska,webm, from 'x.mkv':",
    '  Duration: 00:52:10.04, start: 0.000000, bitrate: 2102 kb/s',
    `  Stream #0:0: Video: ${video}`,
    '  Stream #0:1(fre): Audio: eac3, 48000 Hz, 5.1(side), fltp (default)'
  ]

  it('reads fps, then tbr', () => {
    expect(parseFrameRate(printed('hevc (Main 10), none(tv), 1920x960, SAR 1:1 DAR 2:1, 25 fps, 25 tbr, 1k tbn (default)'))).toBe(25)
    expect(parseFrameRate(printed('h264 (High), none(progressive), 1920x1080, 23.98 fps, 23.98 tbr, 1k tbn'))).toBe(23.98)
    expect(parseFrameRate(printed('h264, none, 1920x1080, 29.97 tbr, 1k tbn'))).toBe(29.97)
  })

  it('is null without a video stream or a rate', () => {
    expect(parseFrameRate(printed('h264, none, 1920x1080, 1k tbn'))).toBeNull()
    expect(parseFrameRate(['  Stream #0:0: Audio: flac, 44100 Hz, stereo'])).toBeNull()
  })
})

describe('frameRateArg and reencodeArgs', () => {
  it('restores NTSC rates to their fraction and leaves others as they are', () => {
    expect(frameRateArg(23.98)).toBe('24000/1001')
    expect(frameRateArg(23.976)).toBe('24000/1001')
    expect(frameRateArg(29.97)).toBe('30000/1001')
    expect(frameRateArg(59.94)).toBe('60000/1001')
    expect(frameRateArg(25)).toBe('25')
    expect(frameRateArg(24)).toBe('24')
  })

  it('numbers frames at the input rate and keys every 4 seconds', () => {
    const args = reencodeArgs(25)
    expect(args.input).toEqual(['-r:v:0', '25'])
    expect(args.output.join(' ')).toContain('-fps_mode:v:0 passthrough -c:v:0 libx264 -preset:v:0 veryfast -crf:v:0 18 -g:v:0 100 -keyint_min:v:0 100 -sc_threshold:v:0 0')
  })
})

describe('readTimestampHealth', () => {
  it('judges what ffmpeg printed even when it ended with an error (a file cut short)', async () => {
    let args: string[] = []
    const run: RunProcess = async (spec) => {
      args = spec.args
      spec.onStdoutLine?.('#tb 0: 1/1000')
      for (let i = 0; i < 100; i += 1) spec.onStdoutLine?.(`0, ${i * 40}, ${Math.floor(i / 4) * 160}, 40, 100, 0x0`)
      return 1
    }
    const health = await readTimestampHealth('/x.mkv', { run, ffmpeg: 'ffmpeg' })
    expect(health.damaged).toBe(true)
    expect(args).toEqual(expect.arrayContaining(['-map', '0:v:0', '-c', 'copy', '-t', '60', '-f', 'framecrc']))
  })
})
