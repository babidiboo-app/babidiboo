import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { ffmpegFileName, FfmpegUnavailable, locateFfmpeg } from './ffmpeg'

describe('the shipped ffmpeg', () => {
  it('is named like the torrent helper: per platform and architecture, .exe on Windows', () => {
    expect(ffmpegFileName('linux', 'x64')).toBe('ffmpeg-linux-x64')
    expect(ffmpegFileName('darwin', 'arm64')).toBe('ffmpeg-darwin-arm64')
    expect(ffmpegFileName('win32', 'x64')).toBe('ffmpeg-win32-x64.exe')
  })

  it('is looked up in the bin folder and nowhere else', () => {
    const asked: string[] = []
    const path = locateFfmpeg('/app/bin', 'linux', 'x64', (candidate) => (asked.push(candidate), true))
    const expected = join('/app/bin', 'ffmpeg-linux-x64')
    expect(path).toBe(expected)
    expect(asked).toEqual([expected])
  })

  it('says how to build it when it is missing', () => {
    expect(() => locateFfmpeg('/app/bin', 'linux', 'x64', () => false)).toThrowError(FfmpegUnavailable)
    expect(() => locateFfmpeg('/app/bin', 'linux', 'x64', () => false)).toThrowError(/pnpm build:ffmpeg/)
  })
})
