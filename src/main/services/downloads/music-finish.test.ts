// Torrent and debrid music goes through the audio finisher (convert / tag) before it is placed in the
// music folder (SPEC "Music — Auto setup"). The finisher itself is tested in ../audio; here the queue's
// side: what it hands over, where files end up, and what the torrent engine is told.
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import type { Db } from '../../db/database'
import { createEventBus } from '../../app/events'
import type { AudioFinisher, FinishRequest, FinishResult } from '../audio/finish'
import type { Naming } from '../files'
import type { ServiceDeps } from '../deps'
import { createDownloadsService, type DownloadsQueue } from './index'
import { MethodFailure, type DownloadJob, type DownloadMethod, type EnqueueRequest, type PlacedFile } from './types'

const naming: Naming = {
  movie: (i) => `${i.title}.${i.extension}`,
  episode: (i) => `${i.showTitle}.${i.extension}`,
  song: (i) => `${i.artist}/${i.album}/${String(i.trackNumber).padStart(2, '0')} ${i.title}.${i.extension}`,
  book: (i) => `${i.title}.${i.extension}`,
  bookVolume: (i) => `${i.series} ${i.volume}.${i.extension}`
}

let root: string
let seeding: string
let db: Db
let allowLossless: boolean
let musicMode: 'default' | 'custom'

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-musicfinish-'))
  seeding = join(root, 'seeding')
  db = createTestDb()
  allowLossless = false
  musicMode = 'custom'
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(async () => {
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

interface Fetched {
  /** Where the method leaves the file: 'seeding' = the hidden folder (a torrent that keeps seeding), 'work' = the job's folder. */
  where: 'seeding' | 'work'
  extension: string
}

function fakeMethod(kind: 'torrent' | 'debrid' | 'ytmusic', fetched: Fetched) {
  const placed: { job: DownloadJob; placed: PlacedFile[] }[] = []
  const method: DownloadMethod & { placed: typeof placed } = {
    kind,
    placed,
    async fetch(job) {
      const dir = fetched.where === 'seeding' ? join(seeding, 'abc') : job.workDir
      await mkdir(dir, { recursive: true })
      return Promise.all(
        job.items.map(async (item) => {
          const path = join(dir, `src-${item.itemId}.${fetched.extension}`)
          await writeFile(path, `original-${item.itemId}`)
          return { itemId: item.itemId, path }
        })
      )
    },
    discard: async () => {},
    afterPlaced: async (job, files) => void placed.push({ job, placed: files })
  }
  return method
}

type Decide = (request: FinishRequest) => Promise<FinishResult>

/** A finisher that records its requests; by default it leaves every file as it is. */
function fakeAudio(decide?: Decide): AudioFinisher & { requests: FinishRequest[] } {
  const requests: FinishRequest[] = []
  return {
    requests,
    async finish(request) {
      requests.push(request)
      return decide ? decide(request) : { path: request.source, action: 'keep' }
    }
  }
}

/** Converts: the MP3 is a new file in the work folder (original kept) or replaces the source (nothing seeds it). */
const converting: Decide = async (request) => {
  const path = request.keepOriginal ? join(request.workDir, `${request.itemId}.mp3`) : request.source.replace(/\.[^.]+$/, '.mp3')
  await mkdir(request.workDir, { recursive: true })
  await writeFile(path, `mp3-of-${request.itemId}`)
  if (!request.keepOriginal) await rm(request.source)
  return { path, action: 'convert' }
}

function build(methods: DownloadMethod[], audio: AudioFinisher | undefined): DownloadsQueue {
  const deps = {
    db,
    events: createEventBus(),
    paths: { userData: join(root, 'userData'), seeding, bin: join(root, 'bin') },
    settings: {
      get: () => ({
        folders: { movies: join(root, 'Movies'), tv: join(root, 'TV'), music: join(root, 'Music') },
        debrid: { service: 'alldebrid' },
        quality: { music: { mode: musicMode, allowLossless } }
      })
    }
  } as unknown as ServiceDeps
  return createDownloadsService(deps, methods, { naming, parse: () => ({ title: 'x', group: 'g' }) as never, audio })
}

function albumRequest(method: DownloadMethod['kind'], songs = 2): EnqueueRequest {
  return {
    title: 'Linkin Park — Meteora',
    media: 'music',
    target: { kind: 'album', albumId: 'rg-1' },
    method,
    release:
      method === 'ytmusic'
        ? { source: 'youtubeMusic', videoId: 'v1', title: 'Meteora', durationSeconds: 100 }
        : { source: 'torrent', rawName: 'Linkin.Park.Meteora.2003.FLAC', site: 'x', magnet: 'magnet:?xt=urn:btih:abc', torrentUrl: null, infohash: 'abc', private: false, sizeBytes: 1 },
    items: Array.from({ length: songs }, (_, n) => ({
      kind: 'song' as const,
      title: `Track ${n + 1}`,
      fileIndex: n,
      recordingId: `rec-${n + 1}`,
      albumId: 'rg-1',
      artist: 'Linkin Park',
      album: 'Meteora',
      year: 2003,
      trackNumber: n + 1
    }))
  }
}

const music = (...parts: string[]) => join(root, 'Music', 'Linkin Park', 'Meteora', ...parts)

async function run(queue: DownloadsQueue, request: EnqueueRequest): Promise<number> {
  const id = queue.enqueue(request)
  queue.start()
  await queue.settled()
  return id
}

describe('torrent music kept in the hidden folder', () => {
  it('hands the finisher the song\'s details, its album, its hidden-folder file, and the lossless setting', async () => {
    const audio = fakeAudio()
    const queue = build([fakeMethod('torrent', { where: 'seeding', extension: 'flac' })], audio)
    await run(queue, albumRequest('torrent', 1))
    const [request] = audio.requests
    expect(request).toMatchObject({
      source: join(seeding, 'abc', `src-${request!.itemId}.flac`),
      albumId: 'rg-1',
      keepOriginal: true,
      allowLossless: false,
      tags: { title: 'Track 1', artist: 'Linkin Park', album: 'Meteora', track: 1, year: '2003' }
    })
    expect(request!.workDir).toBe(join(root, 'userData', 'staging', '1'))
  })

  it('Use defaults turns lossless off, even when the stored flag is true', async () => {
    musicMode = 'default'
    allowLossless = true
    const audio = fakeAudio()
    await run(build([fakeMethod('torrent', { where: 'seeding', extension: 'flac' })], audio), albumRequest('torrent', 1))
    expect(audio.requests[0]!.allowLossless).toBe(false)
  })

  it('Customize passes on Allow lossless as the user set it', async () => {
    allowLossless = true
    const audio = fakeAudio()
    await run(build([fakeMethod('torrent', { where: 'seeding', extension: 'flac' })], audio), albumRequest('torrent', 1))
    expect(audio.requests[0]!.allowLossless).toBe(true)
  })

  it('places the MP3 under its .mp3 name, leaves the original FLAC seeding, and tells the engine the original stayed', async () => {
    const method = fakeMethod('torrent', { where: 'seeding', extension: 'flac' })
    const queue = build([method], fakeAudio(converting))
    const id = await run(queue, albumRequest('torrent', 2))

    expect(queue.list().find((r) => r.id === id)?.state).toBe('done')
    expect(await readFile(music('01 Track 1.mp3'), 'utf8')).toMatch(/^mp3-of-/)
    expect(await readFile(music('02 Track 2.mp3'), 'utf8')).toMatch(/^mp3-of-/)
    expect(existsSync(music('01 Track 1.flac'))).toBe(false)
    for (const file of method.placed[0]!.placed) {
      // The FLAC is still where it seeds; the placed MP3 is a different file the torrent never knew.
      expect(await readFile(join(seeding, 'abc', `src-${file.itemId}.flac`), 'utf8')).toBe(`original-${file.itemId}`)
      expect(file.from).not.toContain(seeding)
      expect(file.kept).toBe(false)
    }
  })

  it('moves a file that already holds the right details into the music folder instead of copying it, so it seeds from there', async () => {
    const method = fakeMethod('torrent', { where: 'seeding', extension: 'mp3' })
    const queue = build([method], fakeAudio())
    await run(queue, albumRequest('torrent', 1))
    const [file] = method.placed[0]!.placed
    expect(await readFile(music('01 Track 1.mp3'), 'utf8')).toBe(`original-${file!.itemId}`)
    expect(existsSync(file!.from)).toBe(false)
    expect(file).toMatchObject({ from: join(seeding, 'abc', `src-${file!.itemId}.mp3`), to: music('01 Track 1.mp3'), kept: false })
  })

  it('copies a tagged file and keeps the original in the hidden folder', async () => {
    const method = fakeMethod('torrent', { where: 'seeding', extension: 'mp3' })
    const tagged: Decide = async (request) => {
      const path = join(request.workDir, `${request.itemId}.mp3`)
      await mkdir(request.workDir, { recursive: true })
      await writeFile(path, 'tagged')
      return { path, action: 'tag' }
    }
    const queue = build([method], fakeAudio(tagged))
    await run(queue, albumRequest('torrent', 1))
    const [file] = method.placed[0]!.placed
    expect(await readFile(music('01 Track 1.mp3'), 'utf8')).toBe('tagged')
    expect(await readFile(join(seeding, 'abc', `src-${file!.itemId}.mp3`), 'utf8')).toBe(`original-${file!.itemId}`)
  })
})

describe('music with nothing to seed (debrid, or torrent seeding off)', () => {
  it('converts in place: the finisher may replace the file, and the MP3 is what gets placed', async () => {
    const audio = fakeAudio(converting)
    const queue = build([fakeMethod('debrid', { where: 'work', extension: 'flac' })], audio)
    await run(queue, albumRequest('debrid', 1))
    expect(audio.requests[0]!.keepOriginal).toBe(false)
    expect(await readFile(music('01 Track 1.mp3'), 'utf8')).toMatch(/^mp3-of-/)
    // Nothing stays behind: the work folder is gone with the FLAC in it.
    expect(existsSync(join(root, 'userData', 'staging', '1'))).toBe(false)
  })
})

describe('what is not touched', () => {
  it('leaves YouTube Music files to the fetcher that already tagged them', async () => {
    const audio = fakeAudio(converting)
    await run(build([fakeMethod('ytmusic', { where: 'work', extension: 'm4a' })], audio), albumRequest('ytmusic', 1))
    expect(audio.requests).toEqual([])
    expect(existsSync(music('01 Track 1.m4a'))).toBe(true)
  })

  it('leaves movies alone', async () => {
    const audio = fakeAudio(converting)
    const request: EnqueueRequest = {
      title: 'Dune',
      media: 'movie',
      target: { kind: 'movie', tmdbId: 1 },
      method: 'torrent',
      release: { source: 'torrent', rawName: 'Dune', site: 'x', magnet: 'magnet:?xt=urn:btih:abc', torrentUrl: null, infohash: 'abc', private: false, sizeBytes: 1 },
      items: [{ kind: 'movie', title: 'Dune', fileIndex: 0, tmdbId: 1, year: 2021 }]
    }
    await run(build([fakeMethod('torrent', { where: 'work', extension: 'mkv' })], audio), request)
    expect(audio.requests).toEqual([])
  })

  it('places music as fetched when no finisher is wired', async () => {
    await run(build([fakeMethod('torrent', { where: 'work', extension: 'mp3' })], undefined), albumRequest('torrent', 1))
    expect(existsSync(music('01 Track 1.mp3'))).toBe(true)
  })
})

describe('when finishing fails', () => {
  it('fails the download with the finisher\'s reason, places nothing, and finishes the song on retry', async () => {
    const method = fakeMethod('debrid', { where: 'work', extension: 'flac' })
    let fail = true
    const audio = fakeAudio(async (request) => {
      if (fail) throw new MethodFailure('diskFull', 'no space')
      return converting(request)
    })
    const queue = build([method], audio)
    const id = await run(queue, albumRequest('debrid', 1))
    expect(queue.list().find((r) => r.id === id)).toMatchObject({ state: 'failed', failure: 'diskFull' })
    expect(existsSync(music('01 Track 1.flac'))).toBe(false)

    fail = false
    queue.retry(id)
    await queue.settled()
    expect(queue.list().find((r) => r.id === id)?.state).toBe('done')
    expect(await readFile(music('01 Track 1.mp3'), 'utf8')).toMatch(/^mp3-of-/)
  })
})
