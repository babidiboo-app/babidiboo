import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { JPEG } from '@test/helpers/music-fetch'
import { createPoliteClient, type Transport } from '../../http/polite'
import { MethodFailure } from '../downloads/types'
import { createAudioFinisher, type AudioFinisher } from './finish'
import type { RunProcess } from './process'
import type { TrackTags } from './tagging'

const SHIPPED = '/app/bin/ffmpeg-linux-x64'
const tags: TrackTags = { title: 'Numb', artist: 'Linkin Park', album: 'Meteora', track: 13, trackTotal: null, disc: null, discTotal: null, year: '2003' }
const matching = ['title=Numb', 'artist=Linkin Park', 'album=Meteora', 'track=13', 'date=2003']

interface Probe {
  codec: string
  tags?: string[]
  cover?: boolean
}

let root: string
let dl: string
let work: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-audio-'))
  dl = join(root, 'dl')
  work = join(root, 'work')
  await mkdir(dl, { recursive: true })
})
afterEach(() => rm(root, { recursive: true, force: true }))

interface World {
  finisher: AudioFinisher
  /** Every ffmpeg start: the program and its arguments. */
  calls: { command: string; args: string[] }[]
  /** Cover Art Archive requests. */
  coverRequests: string[]
  writes: () => { command: string; args: string[] }[]
}

/** A stand-in for ffmpeg that answers the description request per input file and writes the output of a write. */
function world(files: Record<string, Probe>, options: { cover?: 'jpg' | 'none' | 'offline'; fail?: string } = {}): World {
  const calls: World['calls'] = []
  const coverRequests: string[] = []
  const run: RunProcess = async ({ command, args, onStdoutLine, onStderrLine }) => {
    calls.push({ command, args })
    const input = args[args.indexOf('-i') + 1]!
    if (args.includes('ffmetadata')) {
      const probe = files[input]
      if (!probe) return 254
      for (const line of probe.tags ?? []) onStdoutLine?.(line)
      onStderrLine?.(`  Stream #0:0: Audio: ${probe.codec}, 44100 Hz, stereo`)
      if (probe.cover) onStderrLine?.('  Stream #0:1: Video: mjpeg, 500x500 (attached pic)')
      return 0
    }
    if (options.fail) {
      onStderrLine?.(options.fail)
      return 1
    }
    await writeFile(args.at(-1)!, `written from ${input}`)
    return 0
  }
  const transport: Transport = async (request) => {
    coverRequests.push(request.url)
    if (options.cover === 'offline') throw Object.assign(new Error('offline'), { code: 'NETWORK' })
    return options.cover === 'none' ? { status: 404, headers: {}, body: new Uint8Array() } : { status: 200, headers: {}, body: JPEG }
  }
  const finisher = createAudioFinisher({
    http: createPoliteClient({ transport, sleep: async () => {}, maxRetries: 0 }),
    binDir: '/app/bin',
    run,
    platform: 'linux',
    arch: 'x64',
    ffmpeg: () => SHIPPED
  })
  return { finisher, calls, coverRequests, writes: () => calls.filter((c) => !c.args.includes('ffmetadata')) }
}

async function file(name: string, body = 'audio'): Promise<string> {
  const path = join(dl, name)
  await writeFile(path, body)
  return path
}

const request = (source: string, over: Partial<Parameters<AudioFinisher['finish']>[0]> = {}) => ({
  itemId: 7,
  source,
  tags,
  albumId: 'rg-1',
  workDir: work,
  keepOriginal: false,
  allowLossless: false,
  ...over
})

const argAfter = (args: string[], flag: string): string | undefined => args[args.indexOf(flag) + 1]

describe('lossless music becomes MP3 320', () => {
  it('encodes with LAME at 320 kbps, writes our details and the cover, and replaces the FLAC when nothing seeds it', async () => {
    const source = await file('01 Numb.flac')
    const w = world({ [source]: { codec: 'flac', tags: ['title=Numb'] } })
    const result = await w.finisher.finish(request(source))

    expect(result).toEqual({ action: 'convert', path: join(dl, '01 Numb.mp3') })
    expect(await readFile(result.path, 'utf8')).toBe(`written from ${source}`)
    expect(existsSync(source)).toBe(false)
    const [write] = w.writes()
    expect(write!.command).toBe(SHIPPED)
    expect(argAfter(write!.args, '-c:a')).toBe('libmp3lame')
    expect(argAfter(write!.args, '-b:a')).toBe('320k')
    expect(write!.args).toContain('attached_pic')
    expect(write!.args.filter((arg, i) => write!.args[i - 1] === '-metadata')).toEqual(
      expect.arrayContaining(['title=Numb', 'artist=Linkin Park', 'album=Meteora', 'track=13', 'date=2003'])
    )
    // Never a half-written file left behind.
    expect(await readdir(dl)).toEqual(['01 Numb.mp3'])
  })

  it('leaves the original FLAC alone when it must keep seeding, and makes the MP3 in the download\'s own folder', async () => {
    const source = await file('01 Numb.flac')
    const w = world({ [source]: { codec: 'flac' } })
    const result = await w.finisher.finish(request(source, { keepOriginal: true }))

    expect(result).toEqual({ action: 'convert', path: join(work, '7.mp3') })
    expect(await readFile(source, 'utf8')).toBe('audio')
    expect(existsSync(result.path)).toBe(true)
  })

  it('does so even for a lossless file whose details already match', async () => {
    const source = await file('a.flac')
    const w = world({ [source]: { codec: 'flac', tags: matching, cover: true } })
    expect((await w.finisher.finish(request(source))).action).toBe('convert')
  })

  it('does not convert when the user allows lossless', async () => {
    const source = await file('a.flac')
    const w = world({ [source]: { codec: 'flac', tags: matching, cover: true } })
    expect(await w.finisher.finish(request(source, { allowLossless: true }))).toEqual({ action: 'keep', path: source })
    expect(w.writes()).toHaveLength(0)
  })
})

describe('tagging', () => {
  it('leaves a file that already holds the same details and a cover completely untouched', async () => {
    const source = await file('a.mp3')
    const w = world({ [source]: { codec: 'mp3', tags: matching, cover: true } })
    expect(await w.finisher.finish(request(source))).toEqual({ action: 'keep', path: source })
    expect(w.writes()).toHaveLength(0)
    expect(await readFile(source, 'utf8')).toBe('audio')
  })

  it('copies the audio untouched into a tagged file that takes the original\'s place, keeping none of the tags it came with', async () => {
    const source = await file('a.m4a')
    const w = world({ [source]: { codec: 'aac', tags: ['title=Numb (remaster)'] } })
    const result = await w.finisher.finish(request(source))
    expect(result).toEqual({ action: 'tag', path: source })
    expect(await readFile(source, 'utf8')).toBe(`written from ${source}`)
    const [write] = w.writes()
    expect(write!.args[write!.args.indexOf('-c') + 1]).toBe('copy')
    expect(argAfter(write!.args, '-map_metadata')).toBe('-1')
    expect(await readdir(dl)).toEqual(['a.m4a'])
  })

  describe('uploader tags', () => {
    const junk = ['comment=PMEDIA', 'publisher=PMEDIA', 'encoded_by=Some Ripper', 'encoder=LAME3.100', 'website=https://tracker.example']

    it('rewrites a file whose details match but that carries uploader tags, writing only our own tags', async () => {
      const source = await file('a.mp3')
      const w = world({ [source]: { codec: 'mp3', tags: [...matching, ...junk], cover: true } })
      const result = await w.finisher.finish(request(source))
      expect(result.action).toBe('tag')
      const [write] = w.writes()
      expect(argAfter(write!.args, '-map_metadata')).toBe('-1')
      const written = write!.args.filter((arg, i) => write!.args[i - 1] === '-metadata')
      expect(written).toEqual(['title=Numb', 'artist=Linkin Park', 'album_artist=Linkin Park', 'album=Meteora', 'track=13', 'date=2003'])
      expect(written.join('\n')).not.toMatch(/PMEDIA|Ripper|LAME|tracker/)
    })

    it('drops them when converting lossless too', async () => {
      const source = await file('a.flac')
      const w = world({ [source]: { codec: 'flac', tags: [...matching, ...junk] } })
      await w.finisher.finish(request(source))
      expect(argAfter(w.writes()[0]!.args, '-map_metadata')).toBe('-1')
    })

    it('never writes to a seeding original: the clean copy is made in the download\'s own folder', async () => {
      const source = await file('a.mp3', 'seeded bytes')
      const w = world({ [source]: { codec: 'mp3', tags: [...matching, ...junk], cover: true } })
      const result = await w.finisher.finish(request(source, { keepOriginal: true }))
      expect(result).toEqual({ action: 'tag', path: join(work, '7.mp3') })
      expect(await readFile(source, 'utf8')).toBe('seeded bytes')
      expect(await readdir(dl)).toEqual(['a.mp3'])
      for (const { args } of w.writes()) {
        expect(args.at(-1)).not.toBe(source)
        expect(args.at(-1)!.startsWith(work)).toBe(true)
        expect(argAfter(args, '-i')).toBe(source)
      }
    })

    it('still leaves a file with our tags only, and a cover, untouched', async () => {
      const source = await file('a.mp3')
      const w = world({ [source]: { codec: 'mp3', tags: matching, cover: true } })
      expect((await w.finisher.finish(request(source, { keepOriginal: true }))).action).toBe('keep')
      expect(w.writes()).toHaveLength(0)
    })
  })

  it('tags a copy next to a kept original, never the original', async () => {
    const source = await file('a.mp3')
    const w = world({ [source]: { codec: 'mp3', tags: [] } })
    const result = await w.finisher.finish(request(source, { keepOriginal: true }))
    expect(result).toEqual({ action: 'tag', path: join(work, '7.mp3') })
    expect(await readFile(source, 'utf8')).toBe('audio')
  })

  it('adds a missing cover to a file whose details match', async () => {
    const source = await file('a.mp3')
    const w = world({ [source]: { codec: 'mp3', tags: matching, cover: false } })
    expect((await w.finisher.finish(request(source))).action).toBe('tag')
  })

  it('tags without a cover when the archive has none, and then keeps a file that matches', async () => {
    const source = await file('a.mp3')
    const w = world({ [source]: { codec: 'mp3', tags: matching, cover: false } }, { cover: 'none' })
    expect((await w.finisher.finish(request(source))).action).toBe('keep')
    const other = await file('b.mp3')
    const w2 = world({ [other]: { codec: 'mp3', tags: [] } }, { cover: 'none' })
    await w2.finisher.finish(request(other))
    expect(w2.writes()[0]!.args).not.toContain('attached_pic')
  })

  it('asks for the cover once per album and download, however many tracks', async () => {
    const a = await file('a.flac')
    const b = await file('b.flac')
    const w = world({ [a]: { codec: 'flac' }, [b]: { codec: 'flac' } })
    await w.finisher.finish(request(a))
    await w.finisher.finish(request(b, { itemId: 8 }))
    expect(w.coverRequests).toEqual(['https://coverartarchive.org/release-group/rg-1/front'])
    expect(w.writes().map((c) => argAfter(c.args, '-i'))).toEqual([a, b])
    expect(w.writes()[1]!.args.filter((arg, i) => w.writes()[1]!.args[i - 1] === '-i')[1]).toBe(join(work, 'cover.jpg'))
  })

  it('looks for no cover when the item names no album', async () => {
    const source = await file('a.flac')
    const w = world({ [source]: { codec: 'flac' } })
    await w.finisher.finish(request(source, { albumId: null }))
    expect(w.coverRequests).toEqual([])
    expect(w.writes()[0]!.args).not.toContain('attached_pic')
  })
})

describe('failures', () => {
  it('says to build ffmpeg when the shipped one is missing, without touching the file', async () => {
    const source = await file('a.flac')
    const finisher = createAudioFinisher({ http: createPoliteClient({ transport: async () => ({ status: 404, headers: {}, body: new Uint8Array() }) }), binDir: join(root, 'no-bin'), platform: 'linux', arch: 'x64' })
    const error = await finisher.finish(request(source)).catch((e: unknown) => e)
    expect(error).toBeInstanceOf(MethodFailure)
    expect((error as MethodFailure).code).toBe('converterMissing')
    expect((error as MethodFailure).message).toContain('pnpm build:ffmpeg')
    expect(existsSync(source)).toBe(true)
  })

  it('fails the item, leaves the original and no partial file when ffmpeg cannot write, and names a full disk', async () => {
    const source = await file('a.flac')
    const w = world({ [source]: { codec: 'flac' } }, { fail: 'av_interleaved_write_frame(): No space left on device' })
    const error = (await w.finisher.finish(request(source)).catch((e: unknown) => e)) as MethodFailure
    expect(error).toBeInstanceOf(MethodFailure)
    expect(error.code).toBe('diskFull')
    expect(await readdir(dl)).toEqual(['a.flac'])
  })

  it('fails as a network problem, not as a bad file, when the cover cannot be fetched', async () => {
    const source = await file('a.flac')
    const w = world({ [source]: { codec: 'flac' } }, { cover: 'offline' })
    const error = (await w.finisher.finish(request(source)).catch((e: unknown) => e)) as MethodFailure
    expect(error.code).toBe('network')
    expect(existsSync(source)).toBe(true)
  })

  it('retries the cover on the next call after a network failure', async () => {
    const source = await file('a.flac')
    let offline = true
    const finisher = createAudioFinisher({
      http: createPoliteClient({
        transport: async () => {
          if (offline) throw Object.assign(new Error('offline'), { code: 'NETWORK' })
          return { status: 200, headers: {}, body: JPEG }
        },
        sleep: async () => {},
        maxRetries: 0
      }),
      binDir: '/app/bin',
      run: async ({ args, onStdoutLine, onStderrLine }) => {
        if (args.includes('ffmetadata')) onStderrLine?.('  Stream #0:0: Audio: flac, 44100 Hz')
        else await writeFile(args.at(-1)!, 'x')
        void onStdoutLine
        return 0
      },
      ffmpeg: () => SHIPPED
    })
    await expect(finisher.finish(request(source))).rejects.toBeInstanceOf(MethodFailure)
    offline = false
    await expect(finisher.finish(request(source))).resolves.toMatchObject({ action: 'convert' })
  })

  it('stops at once when aborted', async () => {
    const source = await file('a.flac')
    const w = world({ [source]: { codec: 'flac' } })
    const controller = new AbortController()
    controller.abort()
    await expect(w.finisher.finish(request(source, { signal: controller.signal }))).rejects.toMatchObject({ name: 'AbortError' })
    expect(w.calls).toHaveLength(0)
  })
})
