import { describe, expect, it } from 'vitest'
import { JPEG } from '@test/helpers/music-fetch'
import { createPoliteClient, type Transport } from '../../http/polite'
import { fetchFullCover, ffmpegTagArgs, OWN_TAG_NAMES, pictureExtension, type TrackTags } from './tagging'

const tags: TrackTags = { title: 'Numb', artist: 'Linkin Park', album: 'Meteora', track: 13, trackTotal: 13, disc: 1, discTotal: 1, year: '2003' }
const argAfter = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1]
const metadata = (args: string[]): string[] => args.flatMap((arg, i) => (args[i - 1] === '-metadata' ? [arg] : []))

describe('tag arguments for ffmpeg', () => {
  it('copies the audio untouched and drops whatever tags came with it', () => {
    const args = ffmpegTagArgs({ input: 'in.m4a', output: 'out.m4a', cover: null, tags })
    expect(args.slice(args.indexOf('-c'), args.indexOf('-c') + 2)).toEqual(['-c', 'copy'])
    expect(args[args.indexOf('-map_metadata') + 1]).toBe('-1')
    expect(args.at(-1)).toBe('out.m4a')
    expect(args).not.toContain('attached_pic')
  })

  it('writes title, artist, album artist, album, track and year', () => {
    expect(metadata(ffmpegTagArgs({ input: 'i', output: 'o', cover: null, tags }))).toEqual([
      'title=Numb',
      'artist=Linkin Park',
      'album_artist=Linkin Park',
      'album=Meteora',
      'track=13/13',
      'date=2003'
    ])
  })

  it('writes the disc only when the album has several, and the year only when known', () => {
    expect(metadata(ffmpegTagArgs({ input: 'i', output: 'o', cover: null, tags: { ...tags, disc: 2, discTotal: 2, year: null } }))).toContain('disc=2/2')
    expect(metadata(ffmpegTagArgs({ input: 'i', output: 'o', cover: null, tags: { ...tags, year: null } })).some((entry) => /^(date|disc)=/.test(entry))).toBe(false)
  })

  it('embeds the cover picture as the front cover when there is one', () => {
    const args = ffmpegTagArgs({ input: 'in.m4a', output: 'out.m4a', cover: 'cover.jpg', tags })
    expect(args.filter((arg, i) => args[i - 1] === '-i')).toEqual(['in.m4a', 'cover.jpg'])
    expect(args).toContain('attached_pic')
  })

  it('keeps a title with an equals sign or quotes in one piece', () => {
    expect(metadata(ffmpegTagArgs({ input: 'i', output: 'o', cover: null, tags: { ...tags, title: 'a=b "c"' } }))).toContain('title=a=b "c"')
  })
})

describe('tag arguments for files we did not fetch ourselves', () => {
  it('encodes to MP3 at the given bit rate, copies the picture, and writes ID3v2.3 with a front-cover label', () => {
    const args = ffmpegTagArgs({ input: 'in.flac', output: 'out.mp3', cover: 'cover.png', tags, audio: { mp3Kbps: 320 } })
    expect(args.slice(args.indexOf('-c:a'), args.indexOf('-c:a') + 6)).toEqual(['-c:a', 'libmp3lame', '-b:a', '320k', '-c:v', 'copy'])
    expect(args[args.indexOf('-id3v2_version') + 1]).toBe('3')
    expect(args).toContain('comment=Cover (front)')
    expect(args).not.toContain('-c')
  })

  it('asks for ID3 options only when the output is an MP3', () => {
    expect(ffmpegTagArgs({ input: 'in.m4a', output: 'out.m4a', cover: 'cover.jpg', tags })).not.toContain('-id3v2_version')
  })

  it('never copies a tag of the source, even when the picture is kept', () => {
    for (const keepPicture of [false, true]) {
      const args = ffmpegTagArgs({ input: 'in.flac', output: 'o.flac', cover: null, tags, keepPicture })
      expect(argAfter(args, '-map_metadata')).toBe('-1')
      expect(argAfter(args, '-map_chapters')).toBe('-1')
      // no encoder tag of ffmpeg's own either
      expect(argAfter(args, '-fflags')).toBe('+bitexact')
      expect(metadata(args).map((entry) => entry.split('=')[0])).toEqual(['title', 'artist', 'album_artist', 'album', 'track', 'date'])
    }
  })

  it('carries the file\'s own picture over only when asked and no new cover is given', () => {
    const kept = ffmpegTagArgs({ input: 'in.flac', output: 'o.flac', cover: null, tags, keepPicture: true })
    expect(kept.slice(kept.indexOf('0:v:0?') - 1, kept.indexOf('0:v:0?') + 1)).toEqual(['-map', '0:v:0?'])
    expect(ffmpegTagArgs({ input: 'in.flac', output: 'o.flac', cover: null, tags })).not.toContain('0:v:0?')
    const replaced = ffmpegTagArgs({ input: 'in.flac', output: 'o.flac', cover: 'c.jpg', tags, keepPicture: true })
    expect(replaced).not.toContain('0:v:0?')
    expect(replaced).toContain('1:v:0')
  })

  it('only ever writes tags that its own list of names covers', () => {
    const written = metadata(ffmpegTagArgs({ input: 'i', output: 'o.mp3', cover: 'c.jpg', tags: { ...tags, disc: 1, discTotal: 2 } })).map((entry) => entry.split('=')[0]!)
    for (const name of written.filter((name) => name !== 'comment')) expect(OWN_TAG_NAMES.has(name)).toBe(true)
  })

  it('writes only the details it has: no track number, no disc, no total', () => {
    const none: TrackTags = { ...tags, track: null, trackTotal: null, disc: null, discTotal: null, year: null }
    expect(metadata(ffmpegTagArgs({ input: 'i', output: 'o', cover: null, tags: none }))).toEqual(['title=Numb', 'artist=Linkin Park', 'album_artist=Linkin Park', 'album=Meteora'])
    expect(metadata(ffmpegTagArgs({ input: 'i', output: 'o', cover: null, tags: { ...none, track: 5 } }))).toContain('track=5')
  })
})

describe('picture kind', () => {
  it('recognises jpeg and png by their first bytes, nothing else', () => {
    expect(pictureExtension(JPEG)).toBe('jpg')
    expect(pictureExtension(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d]))).toBe('png')
    expect(pictureExtension(new TextEncoder().encode('<html>'))).toBeNull()
    expect(pictureExtension(new Uint8Array())).toBeNull()
  })
})

describe('the full-size cover', () => {
  const clientFor = (status: number, body: Uint8Array) => {
    const urls: string[] = []
    const transport: Transport = async (request) => {
      urls.push(request.url)
      return { status, headers: {}, body }
    }
    return { http: createPoliteClient({ transport, sleep: async () => {}, maxRetries: 0 }), urls }
  }

  it('comes from the Cover Art Archive, by album id', async () => {
    const { http, urls } = clientFor(200, JPEG)
    await expect(fetchFullCover(http, 'abc/def')).resolves.toEqual({ bytes: JPEG, extension: 'jpg' })
    expect(urls).toEqual(['https://coverartarchive.org/release-group/abc%2Fdef/front'])
  })

  it('is null when the archive has none', async () => {
    await expect(fetchFullCover(clientFor(404, new Uint8Array()).http, 'x')).resolves.toBeNull()
  })

  it('is null when what comes back is not a picture', async () => {
    await expect(fetchFullCover(clientFor(200, new TextEncoder().encode('<html>')).http, 'x')).resolves.toBeNull()
  })
})
