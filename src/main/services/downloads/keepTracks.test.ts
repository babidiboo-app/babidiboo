// The language step of a finished film or episode, as the Downloads tab sees it (SPEC › Downloads tab, Keeping only
// some languages): the row is not Complete until the person has answered, "Ask me later" comes back by itself, and
// music never waits. ffmpeg is faked: it describes a file with Japanese and Italian voices.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import type { DownloadRow, LanguageRequest } from '@shared/types'
import type { Db } from '../../db/database'
import { createEventBus } from '../../app/events'
import type { RunProcess } from '../audio/process'
import type { ServiceDeps } from '../deps'
import type { Naming } from '../files'
import { createDownloadsService, type DownloadsQueue } from './index'
import { ASK_AGAIN_MS } from './keepTracks'
import type { DownloadMethod, EnqueueRequest } from './types'

const naming: Naming = {
  movie: (i) => `${i.title}/${i.title}.${i.extension}`,
  episode: (i) => `${i.showTitle}/${i.showTitle} S${i.season}E${i.episode}.${i.extension}`,
  song: (i) => `${i.artist}/${i.album}/${i.title}.${i.extension}`,
  book: (i) => `${i.title}.${i.extension}`,
  bookVolume: (i) => `${i.series} ${i.volume}.${i.extension}`
}
const parse = () => ({ title: 'x', resolution: '1080p', source: 'WEB-DL', codec: 'x264', group: 'NTb' })

/** What ffmpeg prints about any file here: Japanese and Italian voices, English and Italian subtitles. */
const described = [
  '  Duration: 00:00:06.02, start: 0.000000, bitrate: 847 kb/s',
  '  Stream #0:0: Video: h264, none(tv, progressive), 640x360, 24 fps',
  '  Stream #0:1(jpn): Audio: aac, 44100 Hz, mono, fltp (default)',
  '  Stream #0:2(ita): Audio: ac3, 44100 Hz, mono, 96 kb/s',
  '  Stream #0:3(eng): Subtitle: subrip',
  '  Stream #0:4(ita): Subtitle: subrip',
  'At least one output file must be specified'
]
const ffmpeg: RunProcess = async ({ onStderrLine }) => {
  for (const line of described) onStderrLine?.(line)
  return 1
}

/** The film's own language (Japanese here) with English subtitles. */
const japanese: LanguageRequest = { audio: [{ lang: 'original', need: 'must' }], playsFirst: 'original', subtitles: ['en'] }

const method: DownloadMethod = {
  kind: 'torrent',
  async fetch(job) {
    await mkdir(job.workDir, { recursive: true })
    return Promise.all(
      job.items.map(async (item) => {
        const path = join(job.workDir, `item-${item.itemId}.${item.kind === 'song' ? 'mp3' : 'mkv'}`)
        await writeFile(path, 'data')
        return { itemId: item.itemId, path }
      })
    )
  },
  discard: async () => undefined
}

const movie = (): EnqueueRequest => ({
  title: 'Spirited Away (2001)',
  media: 'movie',
  target: { kind: 'movie', tmdbId: 129 },
  method: 'torrent',
  release: { source: 'torrent', rawName: 'Spirited.Away.2001.1080p.WEB-DL-NTb', site: '1337x', magnet: 'magnet:?xt=urn:btih:abc', torrentUrl: null, infohash: 'abc', private: false, sizeBytes: 1_000 },
  items: [{ kind: 'movie', title: 'Spirited Away', fileIndex: 0, tmdbId: 129, year: 2001 }],
  originalLanguage: 'ja',
  languages: japanese
})

const album = (): EnqueueRequest => ({
  title: 'Linkin Park — Meteora',
  media: 'music',
  target: { kind: 'album', albumId: 'alb-1' },
  method: 'torrent',
  release: { source: 'torrent', rawName: 'Linkin.Park.Meteora.MP3', site: '1337x', magnet: 'magnet:?xt=urn:btih:def', torrentUrl: null, infohash: 'def', private: false, sizeBytes: 1_000 },
  items: [{ kind: 'song', title: 'Numb', fileIndex: 0, recordingId: 'rec-1', albumId: 'alb-1', artist: 'Linkin Park', album: 'Meteora', year: 2003, trackNumber: 1 }]
})

let root: string
let db: Db
let emitted: DownloadRow[]

function build(): DownloadsQueue {
  const events = createEventBus()
  events.subscribe((event, payload) => void (event === 'downloads.updated' && emitted.push(payload as DownloadRow)))
  const deps = {
    db,
    events,
    paths: { userData: join(root, 'userData'), seeding: join(root, 'seeding'), bin: join(root, 'bin') },
    settings: {
      get: () => ({
        folders: { movies: join(root, 'Movies'), tv: join(root, 'TV'), music: join(root, 'Music') },
        debrid: { service: 'alldebrid' },
        language: 'en',
        languages: { ...japanese, askBeforeAuto: true, extraLanguages: 'ask' }
      })
    }
  } as unknown as ServiceDeps
  const service = createDownloadsService(deps, [method], { naming, parse, networkRetryMs: [], tracks: { run: ffmpeg, ffmpeg: () => 'ffmpeg' } })
  service.start()
  return service
}

const rowOf = (svc: DownloadsQueue, id: number) => svc.list().find((r) => r.id === id)!

async function finishedAndAsking(svc: DownloadsQueue, request: EnqueueRequest = movie()): Promise<number> {
  const id = svc.enqueue(request)
  await vi.waitFor(() => expect(rowOf(svc, id).extraLanguages?.state).toBe('offer'))
  return id
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-keep-'))
  db = createTestDb()
  emitted = []
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(async () => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  await rm(root, { recursive: true, force: true })
})

describe('a finished film waits for its languages', () => {
  it('stops at 90 % and never says Complete before the language choice', async () => {
    const svc = build()
    const id = await finishedAndAsking(svc)
    expect(rowOf(svc, id)).toMatchObject({ state: 'done', progress: 0.9, extraLanguages: { state: 'offer', askAt: null, drops: ['it'], renames: false } })
    // From the moment its files were in place, every update carried an open step: no flash of Complete.
    for (const update of emitted.filter((u) => u.id === id && u.state === 'done')) expect(update.extraLanguages).not.toBeNull()
    expect(emitted.filter((u) => u.id === id).every((u) => u.progress <= 0.9)).toBe(true)
  })

  it('"Leave the file as it is" makes it Complete at 100 %', async () => {
    const svc = build()
    const id = await finishedAndAsking(svc)
    const choice = await svc.tracks(id)
    // Japanese is no audio choice of the app: the request keeps 'original', and the window gets its name apart.
    expect(choice).toMatchObject({ title: 'Spirited Away (2001)', asked: japanese, original: 'ja' })
    await svc.keepAllTracks({ id, itemId: choice!.itemId, sameForOthers: false })
    expect(rowOf(svc, id)).toMatchObject({ state: 'done', progress: 1, extraLanguages: null })
  })

  it('cannot be cleared while it waits', async () => {
    const svc = build()
    const id = await finishedAndAsking(svc)
    svc.clearFinished()
    svc.clear(id)
    expect(rowOf(svc, id)).toBeDefined()
  })

  it('music is Complete at once', async () => {
    const svc = build()
    const id = svc.enqueue(album())
    await vi.waitFor(() => expect(rowOf(svc, id).state).toBe('done'))
    expect(rowOf(svc, id)).toMatchObject({ progress: 1, extraLanguages: null })
  })
})

describe('"Ask me later"', () => {
  it('puts the question aside for 30 minutes, then asks again by itself; nothing is decided meanwhile', async () => {
    const svc = build()
    const id = await finishedAndAsking(svc)
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    svc.askTracks(id, true)
    expect(rowOf(svc, id).extraLanguages).toMatchObject({ state: 'offer', askAt: Date.now() + ASK_AGAIN_MS })
    emitted = []
    vi.advanceTimersByTime(ASK_AGAIN_MS - 1)
    expect(rowOf(svc, id).extraLanguages?.askAt).not.toBeNull()
    vi.advanceTimersByTime(1)
    expect(rowOf(svc, id)).toMatchObject({ state: 'done', progress: 0.9, extraLanguages: { state: 'offer', askAt: null } })
    expect(emitted.at(-1)).toMatchObject({ id, extraLanguages: { askAt: null } })
  })

  it('"Choose languages" brings the question back now', async () => {
    const svc = build()
    const id = await finishedAndAsking(svc)
    svc.askTracks(id, true)
    svc.askTracks(id, false)
    expect(rowOf(svc, id).extraLanguages).toMatchObject({ state: 'offer', askAt: null })
  })

  it('is remembered across a restart, and every start asks again', async () => {
    const first = build()
    const id = await finishedAndAsking(first)
    first.askTracks(id, true)
    expect(db.prepare('SELECT tracks_snoozed_until FROM downloads WHERE id = ?').get(id)).toMatchObject({ tracks_snoozed_until: expect.any(Number) })

    const next = build()
    await next.settled()
    expect(rowOf(next, id)).toMatchObject({ state: 'done', progress: 0.9, extraLanguages: { state: 'offer', askAt: null } })
  })

  it('a start in the middle of removing asks again from the file, not from the earlier unticks', async () => {
    const first = build()
    const id = await finishedAndAsking(first)
    // Stopped while removing what the person had unticked (here: the Japanese sound too).
    db.prepare("UPDATE downloads SET tracks_state = 'working', tracks_extra = ? WHERE id = ?").run(JSON.stringify({ drops: ['ja', 'it'], renames: false }), id)

    const next = build()
    await next.settled()
    await vi.waitFor(() => expect(rowOf(next, id).extraLanguages).toMatchObject({ state: 'offer', askAt: null, drops: ['it'] }))
    expect(rowOf(next, id)).toMatchObject({ state: 'done', progress: 0.9 })
  })
})
