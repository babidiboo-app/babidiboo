import { describe, expect, it } from 'vitest'
import { classifyFailure, parseProgress, ytDlpArgs } from './ytdlp-run'

describe('progress lines', () => {
  it('turns downloaded / total bytes into a fraction', () => {
    expect(parseProgress('babi-progress 1024 4096 0')).toBe(0.25)
    expect(parseProgress('babi-progress 4096 4096 0')).toBe(1)
  })

  it('falls back to the estimated size when the real one is unknown', () => {
    expect(parseProgress('babi-progress 500 0 1000')).toBe(0.5)
  })

  it('never goes past 1 when the estimate was low', () => {
    expect(parseProgress('babi-progress 1500 0 1000')).toBe(1)
  })

  it('ignores lines that are not progress, and progress with no size', () => {
    expect(parseProgress('[ExtractAudio] Not converting audio')).toBeNull()
    expect(parseProgress('babi-progress 100 0 0')).toBeNull()
    expect(parseProgress('babi-progress N/A N/A N/A')).toBeNull()
  })
})

describe('what a failed run means', () => {
  it.each([
    ['ERROR: [youtube] abc: This content isn\'t available, try again later. Your account has been rate-limited by YouTube for up to an hour.', 'serviceRefused', true],
    ['ERROR: unable to download video data: HTTP Error 429: Too Many Requests', 'serviceRefused', true],
    ["ERROR: [youtube] abc: Sign in to confirm you’re not a bot. Use --cookies-from-browser", 'serviceRefused', false],
    ['ERROR: unable to download video data: HTTP Error 403: Forbidden', 'serviceRefused', false],
    ['ERROR: [youtube] abc: Video unavailable', 'noSource', false],
    ['ERROR: [youtube] abc: Private video. Sign in if you\'ve been granted access', 'noSource', false],
    ['ERROR: [youtube] abc: This video is not available in your country', 'noSource', false],
    ['ERROR: unable to download video data: <urlopen error [Errno -3] Temporary failure in name resolution>', 'network', false],
    ['ERROR: [download] Got error: The read operation timed out', 'network', false],
    ['ERROR: unable to write data: [Errno 28] No space left on device', 'diskFull', false],
    ['ERROR: something nobody planned for', 'unknown', false]
  ])('%s → %s', (line, code, rateLimited) => {
    expect(classifyFailure(['[youtube] abc: Downloading webpage', line])).toMatchObject({ code, rateLimited })
  })

  it('reports the last ERROR line as the message, or the last line when there is none', () => {
    expect(classifyFailure(['WARNING: x', 'ERROR: boom', 'tail']).message).toBe('ERROR: boom')
    expect(classifyFailure(['only this']).message).toBe('only this')
    expect(classifyFailure([]).message).toBe('yt-dlp failed')
  })
})

describe('command line', () => {
  const proxy = 'socks5h://u:p@127.0.0.1:41234'
  const args = ytDlpArgs({ videoId: 'abc123', outputStem: '/stage/7.raw', ffmpegLocation: '/bin/ffmpeg', jsRuntime: 'node:/usr/bin/node', proxy })

  it('fetches one video, best audio, as m4a, never with a login', () => {
    expect(args.at(-1)).toBe('https://music.youtube.com/watch?v=abc123')
    expect(args).toContain('--no-playlist')
    expect(args).toContain('--ignore-config')
    expect(args.join(' ')).toContain('-f bestaudio[ext=m4a]/bestaudio/best -x --audio-format m4a')
    expect(args.some((a) => a.includes('cookies') || a.includes('username'))).toBe(false)
    expect(args[args.indexOf('-o') + 1]).toBe('/stage/7.raw.%(ext)s')
  })

  it('hands yt-dlp the JavaScript engine and ffmpeg it should use', () => {
    expect(args[args.indexOf('--js-runtimes') + 1]).toBe('node:/usr/bin/node')
    expect(args[args.indexOf('--ffmpeg-location') + 1]).toBe('/bin/ffmpeg')
  })

  it('sends every name through the app’s private DNS proxy and fetches everything itself', () => {
    expect(args[args.indexOf('--proxy') + 1]).toBe(proxy)
    expect(args[args.indexOf('--downloader') + 1]).toBe('native')
  })
})
