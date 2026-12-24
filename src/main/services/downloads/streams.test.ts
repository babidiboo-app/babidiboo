import { describe, expect, it } from 'vitest'
import { parseTracks } from './streams'

// What the shipped ffmpeg printed for a test file (`ffmpeg -hide_banner -i test.mkv`).
const mkv = [
  "Input #0, matroska,webm, from '/tmp/kt/test.mkv':",
  "  Metadata:",
  "    ENCODER         : Lavf63.1.102",
  "  Duration: 00:00:06.02, start: 0.000000, bitrate: 847 kb/s",
  "  Stream #0:0: Video: h264, none(tv, progressive), 640x360, SAR 1:1 DAR 16:9, 24 fps, 24 tbr, 1k tbn",
  "    Metadata:",
  "      ENCODER         : Lavc63.1.102 libx264",
  "      DURATION        : 00:00:06.000000000",
  "  Stream #0:1(jpn): Audio: aac, 44100 Hz, mono, fltp (default)",
  "    Metadata:",
  "      title           : Japanese",
  "      ENCODER         : Lavc63.1.102 aac",
  "      DURATION        : 00:00:06.023000000",
  "  Stream #0:2(ita): Audio: ac3, 44100 Hz, mono, 96 kb/s",
  "    Metadata:",
  "      title           : Italiano",
  "      ENCODER         : Lavc63.1.102 ac3",
  "      DURATION        : 00:00:06.006000000",
  "  Stream #0:3(eng): Subtitle: subrip, start 0.500000",
  "    Metadata:",
  "      ENCODER         : Lavc63.1.102 srt",
  "      DURATION        : 00:00:05.500000000",
  "  Stream #0:4(ita): Subtitle: subrip, start 0.500000 (forced)",
  "    Metadata:",
  "      title           : Italiano (forced)",
  "      ENCODER         : Lavc63.1.102 srt",
  "      DURATION        : 00:00:05.500000000",
  "At least one output file must be specified"
]

// An mp4 as ffmpeg describes it: stream ids in brackets, the track name under "name", undetermined video.
const mp4 = [
  "[in#0 @ 0x559c3e5bbdc0] UDTA parsing failed retrying raw",
  "    Last message repeated 1 times",
  "Input #0, mov,mp4,m4a,3gp,3g2,mj2, from '/tmp/kt/test.mp4':",
  "  Metadata:",
  "    major_brand     : isom",
  "    minor_version   : 512",
  "    compatible_brands: isomdby1iso2avc1mp41",
  "    encoder         : Lavf63.1.102",
  "  Duration: 00:00:06.00, start: 0.000000, bitrate: 856 kb/s",
  "  Stream #0:0[0x1](und): Video: h264 (High) (avc1 / 0x31637661), yuv420p(progressive), 640x360 [SAR 1:1 DAR 16:9], 677 kb/s, 24 fps, 24 tbr, 16k tbn (default)",
  "    Metadata:",
  "      handler_name    : VideoHandler",
  "      encoder         : Lavc63.1.102 libx264",
  "  Stream #0:1[0x2](jpn): Audio: aac (LC) (mp4a / 0x6134706D), 44100 Hz, mono, fltp, 69 kb/s (default)",
  "    Metadata:",
  "      handler_name    : SoundHandler",
  "      name            : Japanese",
  "  Stream #0:2[0x3](ita): Audio: ac3 (ac-3 / 0x332D6361), 44100 Hz, mono, fltp, 96 kb/s",
  "    Metadata:",
  "      handler_name    : SoundHandler",
  "      name            : Italiano",
  "    Side data:",
  "      Audio Service Type: main",
  "At least one output file must be specified"
]

describe('parseTracks', () => {
  it('reads every track with its language, codec, name and flags, and the length', () => {
    expect(parseTracks(mkv)).toEqual({
      durationSeconds: 6.02,
      tracks: [
        { index: 0, kind: 'video', language: null, codec: 'h264', title: null, channels: null, default: false, forced: false },
        { index: 1, kind: 'audio', language: 'ja', codec: 'aac', title: 'Japanese', channels: 'mono', default: true, forced: false },
        { index: 2, kind: 'audio', language: 'it', codec: 'ac3', title: 'Italiano', channels: 'mono', default: false, forced: false },
        { index: 3, kind: 'subtitle', language: 'en', codec: 'subrip', title: null, channels: null, default: false, forced: false },
        { index: 4, kind: 'subtitle', language: 'it', codec: 'subrip', title: 'Italiano (forced)', channels: null, default: false, forced: true }
      ]
    })
  })

  it('reads ids in brackets, "und" and mp4 track names', () => {
    const { tracks } = parseTracks(mp4)
    expect(tracks.map((t) => [t.index, t.kind, t.language, t.codec, t.title, t.default])).toEqual([
      [0, 'video', null, 'h264', null, true],
      [1, 'audio', 'ja', 'aac', 'Japanese', true],
      [2, 'audio', 'it', 'ac3', 'Italiano', false]
    ])
  })

  it('reads the channel layout of a sound track', () => {
    const line = '  Stream #0:1(eng): Audio: eac3, 48000 Hz, 5.1(side), fltp, 640 kb/s (default)'
    expect(parseTracks([line]).tracks[0]!.channels).toBe('5.1(side)')
  })

  it('stops at a second input', () => {
    expect(parseTracks([...mkv, "Input #1, matroska,webm, from 'b.mkv':", '  Stream #0:9(fra): Audio: opus']).tracks).toHaveLength(5)
  })
})
