import { mkdtemp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fixture } from '@test/helpers/http'
import { createTestDb } from '@test/helpers/db'
import { testDns } from '@test/helpers/dns'
import {
  JPEG,
  argAfter,
  fakeRunner,
  meteora,
  progressLine,
  queueDownload,
  touch,
  type ProcessScript,
  type RunCall
} from '@test/helpers/music-fetch'
import { AppError } from '@shared/errors'
import type { AlbumView } from '@shared/types'
import { createEventBus } from '../../app/events'
import { createPoliteClient, type HttpRequest, type HttpResponse, type Transport } from '../../http/polite'
import type { ServiceDeps } from '../deps'
import type { ChosenRelease, DownloadJob, MethodProgress } from '../downloads/types'
import { MethodFailure } from '../downloads/types'
import type { MusicCatalog } from '../music-catalog'
import type { SettingsService } from '../settings'
import { CATALOG_BUSY_RETRY_MS, createMusicFetcher } from './index'
import { isAbortError } from '../audio/process'

const FAINT = { id: 'rec-faint', title: 'Faint', seconds: 163 }
const NUMB = { id: 'rec-numb', title: 'Numb', seconds: 187 }
const album = meteora([FAINT, NUMB])

type YoutubeRelease = Extract<ChosenRelease, { source: 'youtubeMusic' }>
const release = (videoId = 'vid-faint'): YoutubeRelease => ({ source: 'youtubeMusic', videoId, title: 'Meteora', durationSeconds: 350 })
const withTracks = (tracks: { recordingId: string; videoId: string }[]): YoutubeRelease => ({
  ...release(),
  tracks: tracks.map((track) => ({ ...track, title: '', durationSeconds: 0 }))
})

const json = (value: unknown): HttpResponse => ({ status: 200, headers: {}, body: new TextEncoder().encode(JSON.stringify(value)) })

interface World {
  root: string
  fetcher: ReturnType<typeof createMusicFetcher>
  db: ReturnType<typeof createTestDb>
  calls: RunCall[]
  ytdlp: () => RunCall[]
  ffmpeg: () => RunCall[]
  requests: HttpRequest[]
  stage: (job: DownloadJob) => string
  advance: (ms: number) => void
  queue: (recordings: string[], rel: ChosenRelease, state?: unknown) => DownloadJob
}

interface Options {
  /** What a yt-dlp run does, by video id. Default: write the audio file and succeed. */
  ytdlp?: (videoId: string, call: RunCall) => ProcessScript | undefined
  ffmpeg?: (call: RunCall) => ProcessScript | undefined
  /** Cover Art Archive: a picture, 'none' for 404, or a failure. */
  cover?: Uint8Array | 'none' | Error
  /** The yt-dlp binary is missing and GitHub cannot be reached. */
  noBinary?: boolean
  /** The audio-only ffmpeg is not in the bin folder. */
  noFfmpeg?: boolean
  catalogAlbum?: AlbumView
  /** Replaces the album lookup (a busy MusicBrainz, one that never answers). */
  albumLookup?: (id: string, signal?: AbortSignal) => Promise<AlbumView>
}

let root: string

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-musicfetch-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

async function world(options: Options = {}): Promise<World> {
  const db = createTestDb()
  const requests: HttpRequest[] = []
  const transport: Transport = async (request) => {
    requests.push(request)
    if (request.url.startsWith('https://coverartarchive.org/')) {
      const cover = options.cover ?? JPEG
      if (cover instanceof Error) throw cover
      return cover === 'none' ? { status: 404, headers: {}, body: new Uint8Array() } : { status: 200, headers: {}, body: cover }
    }
    if (request.url.includes('/youtubei/v1/search')) {
      const albums = String(request.body).includes('EgWKAQIY')
      return json(JSON.parse(fixture('music-fetch', albums ? 'search-albums.json' : 'search-songs.json')))
    }
    if (request.url.includes('/youtubei/v1/browse')) return json(JSON.parse(fixture('music-fetch', 'browse-album.json')))
    throw new AppError('NETWORK', `offline: ${request.url}`)
  }
  const http = createPoliteClient({ transport, sleep: async () => {}, maxRetries: 0 })
  const paths = { userData: join(root, 'data'), seeding: join(root, 'seed'), bin: join(root, 'bin') }
  await mkdir(join(paths.userData, 'yt-dlp'), { recursive: true })
  await mkdir(paths.bin, { recursive: true })
  if (!options.noFfmpeg) await writeFile(join(paths.bin, 'ffmpeg-linux-x64'), 'binary')
  let clock = 1_800_000_000_000
  if (!options.noBinary) {
    await writeFile(join(paths.userData, 'yt-dlp', 'yt-dlp'), 'binary')
    const put = db.prepare("INSERT INTO kv (namespace, key, value, updated_at) VALUES ('ytdlp', ?, ?, 'now')")
    for (const [key, value] of [['version', '2026.08.19'], ['checkedAt', String(clock)], ['attemptAt', String(clock)]] as const) put.run(key, value)
  }

  const runner = fakeRunner((call) => {
    if (call.command.endsWith('yt-dlp')) {
      const url = call.args.at(-1) ?? ''
      const videoId = url.slice(url.indexOf('v=') + 2)
      const stem = argAfter(call.args, '-o')!.replace('.%(ext)s', '')
      return (
        options.ytdlp?.(videoId, call) ?? {
          stdout: [progressLine(500, 1000), progressLine(1000, 1000)],
          effect: () => touch(`${stem}.m4a`)
        }
      )
    }
    return options.ffmpeg?.(call) ?? { effect: () => touch(call.args.at(-1)!) }
  })

  const unused = (): never => {
    throw new Error('not used by the music fetcher')
  }
  const catalog: MusicCatalog = {
    openPage: unused,
    search: unused,
    recommended: unused,
    similarArtists: unused,
    albumsLike: unused,
    artist: unused,
    artistTab: unused,
    browse: unused,
    tracklists: unused,
    song: unused,
    album: (id, signal) => options.albumLookup?.(id, signal) ?? Promise.resolve(options.catalogAlbum ?? album)
  }
  const settings: SettingsService = {
    get: unused,
    update: unused,
    setupDone: unused,
    completeSetup: unused,
    setSecret: unused,
    secretsSet: unused,
    secret: unused,
    siteSecret: unused,
    setSiteSecret: unused
  }
  const deps: ServiceDeps = { db, http, events: createEventBus(), paths, settings, dns: testDns }
  const fetcher = createMusicFetcher(deps, catalog, {
    run: runner.run,
    platform: 'linux',
    arch: 'x64',
    now: () => clock,
    sleep: async () => {},
    paceMs: 0,
    ytDlpProxy: async () => 'socks5h://u:p@127.0.0.1:1'
  })
  return {
    root,
    fetcher,
    db,
    calls: runner.calls,
    ytdlp: () => runner.calls.filter((call) => call.command.endsWith('yt-dlp')),
    ffmpeg: () => runner.calls.filter((call) => call.command === join(paths.bin, 'ffmpeg-linux-x64')),
    requests,
    stage: (job) => job.workDir,
    advance: (ms) => void (clock += ms),
    queue: (recordings, rel, state = null) => queueDownload(db, album, recordings, rel, state, join(root, 'work'))
  }
}

const watched = (): { reports: MethodProgress[]; report: (p: MethodProgress) => void } => {
  const reports: MethodProgress[] = []
  return { reports, report: (p) => void reports.push(structuredClone(p)) }
}
const videoOf = (call: RunCall): string => (call.args.at(-1) ?? '').split('v=')[1] ?? ''
const noAbort = new AbortController().signal

async function failure(promise: Promise<unknown>): Promise<MethodFailure> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(MethodFailure)
  return error as MethodFailure
}

describe('fetching an album track by track', () => {
  it('returns one tagged .m4a per song, in the staging folder of the download', async () => {
    const w = await world()
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'vid-faint' }, { recordingId: NUMB.id, videoId: 'vid-numb' }]))
    const files = await w.fetcher.fetch(job, watched().report, noAbort)
    expect(files).toEqual(job.items.map((item) => ({ itemId: item.itemId, path: join(w.stage(job), `${item.itemId}.m4a`) })))
    expect((await readdir(w.stage(job))).sort()).toEqual(files.map((file) => `${file.itemId}.m4a`).sort())
    expect(w.ytdlp().map(videoOf)).toEqual(['vid-faint', 'vid-numb'])
  })

  it('uses the videos Grab already matched and does not look the tracks up again', async () => {
    const w = await world()
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'vid-faint' }, { recordingId: NUMB.id, videoId: 'vid-numb' }]))
    await w.fetcher.fetch(job, watched().report, noAbort)
    expect(w.requests.filter((request) => request.url.includes('youtubei'))).toEqual([])
  })

  it('a single song uses the one video named by the release', async () => {
    const w = await world()
    const job = w.queue([NUMB.id], release('vid-numb'))
    await w.fetcher.fetch(job, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['vid-numb'])
    expect(w.requests.filter((request) => request.url.includes('youtubei'))).toEqual([])
  })

  it('looks every track up when the release lists no videos, taking each from the album page', async () => {
    const w = await world()
    const job = w.queue([FAINT.id, NUMB.id], release('unused'))
    await w.fetcher.fetch(job, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['LYU-8IFcDPw', 'kXYiU_JCYtU'])
    expect(w.requests.filter((request) => request.url.includes('/browse'))).toHaveLength(1)
  })

  it('has no source for a track no YouTube Music video passes the rules for', async () => {
    const w = await world({ catalogAlbum: meteora([{ id: 'rec-x', title: 'A Song Nobody Uploaded', seconds: 200 }, NUMB]) })
    const job = queueDownload(w.db, meteora([{ id: 'rec-x', title: 'A Song Nobody Uploaded', seconds: 200 }, NUMB]), ['rec-x', NUMB.id], release('unused'), null, join(root, 'work'))
    const error = await failure(w.fetcher.fetch(job, watched().report, noAbort))
    expect(error.code).toBe('noSource')
    expect(w.ytdlp()).toEqual([])
  })

  it('starts yt-dlp with the video, no login, and the engine and ffmpeg it should use', async () => {
    const w = await world()
    await w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watched().report, noAbort)
    const [call] = w.ytdlp()
    expect(call?.args.at(-1)).toBe('https://music.youtube.com/watch?v=vid-numb')
    expect(argAfter(call!.args, '--js-runtimes')).toMatch(/^node:/)
    expect(call?.env).toMatchObject({ ELECTRON_RUN_AS_NODE: '1' })
    expect(argAfter(call!.args, '--ffmpeg-location')).toBe(join(w.root, 'bin', 'ffmpeg-linux-x64'))
    expect(call?.args.join(' ')).not.toMatch(/cookies|password|username/)
  })
})

describe('progress', () => {
  it('rises steadily over the whole album, per track with yt-dlp\'s own numbers, ending at 1', async () => {
    const w = await world()
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'a' }, { recordingId: NUMB.id, videoId: 'b' }]))
    const { reports, report } = watched()
    await w.fetcher.fetch(job, report, noAbort)
    const values = reports.map((r) => r.progress)
    expect(values).toEqual([...values].sort((a, b) => a - b))
    expect(values.at(-1)).toBe(1)
    expect(values.every((value) => value >= 0 && value <= 1)).toBe(true)
    const firstTrackDone = values.findIndex((value) => value >= 0.5)
    expect(values.slice(0, firstTrackDone).length).toBeGreaterThan(1) // it moved during the first track
    expect(reports.map((r) => r.stage)).toContain('searching')
    expect(reports.map((r) => r.stage)).toContain('preparing')
    // No percentage and no "downloading" before the first byte: the first reports of a track are searching/resolving at 0.
    const firstBytes = reports.findIndex((r) => r.stage === 'downloading')
    expect(reports.slice(0, firstBytes).every((r) => r.stage !== 'downloading' && r.progress === 0)).toBe(true)
    // After the first byte the row never falls back to a lookup stage; only the album's last tagging says "preparing".
    const after = reports.slice(firstBytes).map((r) => r.stage)
    const tagging = after.indexOf('preparing')
    expect(after.slice(0, tagging).every((stage) => stage === 'downloading')).toBe(true)
    expect(after.slice(tagging).every((stage) => stage === 'preparing')).toBe(true)
    expect(reports.find((r) => r.progress === 0.5)?.stage).toBe('downloading')
  })

  it('saves which songs are finished with every report, so a restart can continue', async () => {
    const w = await world()
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'a' }, { recordingId: NUMB.id, videoId: 'b' }]))
    const { reports, report } = watched()
    await w.fetcher.fetch(job, report, noAbort)
    const [first, second] = job.items
    expect(reports[0]?.methodState).toEqual({ done: {} })
    expect(reports.at(-1)?.methodState).toEqual({
      done: { [first!.itemId]: join(w.stage(job), `${first!.itemId}.m4a`), [second!.itemId]: join(w.stage(job), `${second!.itemId}.m4a`) }
    })
    // After the first song and before the second finishes, only the first is listed.
    const between = reports.find((r) => JSON.stringify(r.methodState).includes(String(first!.itemId)) && !JSON.stringify(r.methodState).includes(`"${second!.itemId}"`))
    expect(between).toBeDefined()
  })
})

describe('tags and cover', () => {
  it('writes our tags (not YouTube\'s) and the full-size cover into the file', async () => {
    const w = await world()
    const job = w.queue([NUMB.id], release('vid-numb'))
    await w.fetcher.fetch(job, watched().report, noAbort)
    const [call] = w.ffmpeg()
    const args = call!.args
    const meta = args.flatMap((arg, i) => (args[i - 1] === '-metadata' ? [arg] : []))
    expect(meta).toEqual(expect.arrayContaining(['title=Numb', 'artist=Linkin Park', 'album_artist=Linkin Park', 'album=Meteora', 'track=2/2', 'date=2003']))
    expect(args).toContain('attached_pic')
    expect(argAfter(args, '-map_metadata')).toBe('-1')
    expect(args.at(-1)).toBe(join(w.stage(job), `${job.items[0]!.itemId}.m4a`))
  })

  it('a song found on YouTube Music by its names is tagged from those names, without the catalog or a cover', async () => {
    const w = await world({ albumLookup: () => Promise.reject(new Error('the catalog lists no such album')) })
    const queued = w.queue([NUMB.id], release('vid-lost'))
    const job: DownloadJob = {
      ...queued,
      target: { kind: 'ytmSong', videoId: 'vid-lost', title: 'Lost Demo', artist: 'Linkin Park', album: null, durationSeconds: null }
    }
    await w.fetcher.fetch(job, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['vid-lost'])
    const args = w.ffmpeg()[0]!.args
    const meta = args.flatMap((arg, i) => (args[i - 1] === '-metadata' ? [arg] : []))
    expect(meta).toEqual(expect.arrayContaining(['title=Lost Demo', 'artist=Linkin Park', 'album=Lost Demo', 'track=1/1']))
    expect(args).not.toContain('attached_pic')
    expect(w.requests.filter((request) => request.url.includes('coverartarchive'))).toEqual([])
  })

  it('asks the Cover Art Archive once for the whole album', async () => {
    const w = await world()
    await w.fetcher.fetch(w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'a' }, { recordingId: NUMB.id, videoId: 'b' }])), watched().report, noAbort)
    expect(w.requests.filter((request) => request.url === 'https://coverartarchive.org/release-group/rg-meteora/front')).toHaveLength(1)
    expect(w.ffmpeg()).toHaveLength(2)
    for (const call of w.ffmpeg()) expect(call.args).toContain('attached_pic')
  })

  it('tags without a cover when the archive has none, and still finishes', async () => {
    const w = await world({ cover: 'none' })
    const files = await w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watched().report, noAbort)
    expect(files).toHaveLength(1)
    expect(w.ffmpeg()[0]?.args).not.toContain('attached_pic')
  })

  it('tags without a cover when the archive sends something that is not a picture', async () => {
    const w = await world({ cover: new TextEncoder().encode('<html>oops</html>') })
    await w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watched().report, noAbort)
    expect(w.ffmpeg()[0]?.args).not.toContain('attached_pic')
  })

  it('fails as a network problem when the cover cannot be reached at all', async () => {
    const w = await world({ cover: new Error('socket hang up') })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watched().report, noAbort))
    expect(error.code).toBe('network')
  })

  it('leaves no cover or half-made files in the staging folder', async () => {
    const w = await world()
    const job = w.queue([NUMB.id], release('vid-numb'))
    await w.fetcher.fetch(job, watched().report, noAbort)
    expect(await readdir(w.stage(job))).toEqual([`${job.items[0]!.itemId}.m4a`])
  })

  it('numbers tracks within their disc and writes the disc only for multi-disc albums', async () => {
    const two = meteora([{ id: 'd1', title: 'One', seconds: 100, disc: 1 }, { id: 'd2', title: 'Two', seconds: 100, disc: 2 }, { id: 'd3', title: 'Three', seconds: 100, disc: 2 }])
    const w = await world({ catalogAlbum: two })
    const job = queueDownload(w.db, two, ['d3'], release('vid-three'), null, join(root, 'work'))
    await w.fetcher.fetch(job, watched().report, noAbort)
    const args = w.ffmpeg()[0]!.args
    expect(args).toContain('disc=2/2')
    expect(args).toContain('track=3/2')
  })
})

describe('when yt-dlp fails', () => {
  const failing = (stderr: string[]): Options => ({ ytdlp: () => ({ stderr, code: 1 }) })

  it.each([
    [['ERROR: [youtube] x: Video unavailable'], 'noSource'],
    [['ERROR: [youtube] x: Private video. Sign in if you\'ve been granted access'], 'noSource'],
    [['ERROR: unable to download video data: <urlopen error [Errno -3] Temporary failure in name resolution>'], 'network'],
    [['ERROR: unable to write data: [Errno 28] No space left on device'], 'diskFull'],
    [['ERROR: unable to download video data: HTTP Error 403: Forbidden'], 'serviceRefused'],
    [['ERROR: nobody planned for this'], 'unknown']
  ])('%j is %s', async (stderr, code) => {
    const w = await world(failing(stderr))
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe(code)
    expect(error.retryAfterMs).toBeUndefined()
  })

  it('carries yt-dlp\'s own last complaint as the reason', async () => {
    const w = await world(failing(['WARNING: something', 'ERROR: [youtube] x: Video unavailable']))
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.message).toContain('Video unavailable')
  })

  it('fails when yt-dlp cannot start, without taking the app down', async () => {
    const w = await world({ ytdlp: () => ({ fail: new Error('spawn EACCES') }) })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe('unknown')
    expect(error.message).toContain('EACCES')
  })

  it('fails when yt-dlp says it finished but left no file', async () => {
    const w = await world({ ytdlp: () => ({ stdout: [progressLine(1, 1)] }) })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe('unknown')
  })

  it('fails when ffmpeg cannot write the tags, and names a full disk as such', async () => {
    const w = await world({ ffmpeg: () => ({ code: 1, stderr: ['av_interleaved_write_frame(): No space left on device'] }) })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe('diskFull')
  })

  it('fails with a clear message, before asking YouTube for anything, when the shipped ffmpeg is missing', async () => {
    const w = await world({ noFfmpeg: true })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe('converterMissing')
    expect(error.message).toContain('pnpm build:ffmpeg')
    expect(w.ytdlp()).toEqual([])
  })

  it('fails when ffmpeg cannot start', async () => {
    const w = await world({ ffmpeg: () => ({ fail: new Error('spawn ffmpeg ENOENT') }) })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe('unknown')
    expect(error.message).toContain('ffmpeg')
  })

  it('fails as a network problem when there is no yt-dlp yet and GitHub cannot be reached', async () => {
    const w = await world({ noBinary: true })
    const error = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))
    expect(error.code).toBe('network')
    expect(w.ytdlp()).toEqual([])
  })

  it('does not stop at a failed song: songs finished before it stay recorded for the next try', async () => {
    const w = await world({ ytdlp: (videoId) => (videoId === 'b' ? { stderr: ['ERROR: Video unavailable'], code: 1 } : undefined) })
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'a' }, { recordingId: NUMB.id, videoId: 'b' }]))
    const { reports, report } = watched()
    await failure(w.fetcher.fetch(job, report, noAbort))
    expect(Object.keys((reports.at(-1)?.methodState as { done: object }).done)).toEqual([String(job.items[0]!.itemId)])
  })
})

describe('when YouTube asks us to slow down', () => {
  const limited: Options['ytdlp'] = () => ({ stderr: ['ERROR: [youtube] x: This content isn\'t available, try again later. Your account has been rate-limited by YouTube.'], code: 1 })
  const fetchNumb = (w: World) => failure(w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort))

  // Reported 2026-10-27: "any issue on youtube should fallback to torrents, not fail" — the row falls back instead of waiting.
  it('fails as "service refused" with no wait, so the row falls back to torrents', async () => {
    const w = await world({ ytdlp: limited })
    const error = await fetchNumb(w)
    expect(error.code).toBe('serviceRefused')
    expect(error.retryAfterMs).toBeUndefined()
  })

  it('does not call YouTube again inside the wait, whatever download asks', async () => {
    const w = await world({ ytdlp: limited })
    await fetchNumb(w)
    w.advance(4 * 60_000)
    const error = await failure(w.fetcher.fetch(w.queue([FAINT.id], release('v2')), watched().report, noAbort))
    expect(error.code).toBe('serviceRefused')
    expect(error.retryAfterMs).toBeUndefined()
    expect(w.ytdlp()).toHaveLength(1)
  })

  it('doubles the wait each time it happens again, up to an hour', async () => {
    const w = await world({ ytdlp: limited })
    await fetchNumb(w)
    // Minutes until YouTube is asked again: one minute at a time, a download tried each minute.
    const waits: number[] = []
    for (let i = 0; i < 5; i++) {
      const calls = w.ytdlp().length
      let minutes = 0
      while (w.ytdlp().length === calls) {
        w.advance(60_000)
        minutes++
        await fetchNumb(w)
      }
      waits.push(minutes)
    }
    expect(waits).toEqual([10, 20, 40, 60, 60])
  })

  it('goes back to the short wait once a download got through', async () => {
    let refuse = true
    const w = await world({
      ytdlp: (videoId, call) => {
        if (refuse) return limited(videoId, call)
        const stem = argAfter(call.args, '-o')!.replace('.%(ext)s', '')
        return { effect: () => touch(`${stem}.m4a`) }
      }
    })
    await fetchNumb(w)
    w.advance(10 * 60_000 + 1)
    await fetchNumb(w)
    w.advance(20 * 60_000 + 1)
    refuse = false
    await w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, noAbort)
    refuse = true
    await fetchNumb(w)
    const calls = w.ytdlp().length
    w.advance(10 * 60_000 + 1)
    await fetchNumb(w)
    expect(w.ytdlp()).toHaveLength(calls + 1)
  })

  it('does not mark an ordinary failure as a reason to wait', async () => {
    const w = await world({ ytdlp: () => ({ stderr: ['ERROR: Video unavailable'], code: 1 }) })
    await fetchNumb(w)
    await fetchNumb(w)
    expect(w.ytdlp()).toHaveLength(2)
  })
})

describe('the songs a failed job already has', () => {
  it('lists the songs that arrived complete and are still on disk, so the queue can keep them', async () => {
    const w = await world()
    const job = w.queue([NUMB.id, FAINT.id], release('v'))
    const kept = join(job.workDir, 'kept.m4a')
    await mkdir(job.workDir, { recursive: true })
    await touch(kept)
    const gone = join(job.workDir, 'gone.m4a')
    const [numb, faint] = job.items
    const files = await w.fetcher.finished!({ ...job, methodState: { done: { [String(numb!.itemId)]: kept, [String(faint!.itemId)]: gone } } })
    expect(files).toEqual([{ itemId: numb!.itemId, path: kept }])
  })
})

describe('when MusicBrainz is busy while the album is read', () => {
  it('says it is looking before the album has come', async () => {
    const asked = Promise.withResolvers<void>()
    const answer = Promise.withResolvers<AlbumView>()
    const w = await world({
      albumLookup: () => {
        asked.resolve()
        return answer.promise
      }
    })
    const watch = watched()
    const done = w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watch.report, noAbort)
    await asked.promise
    expect(watch.reports).toEqual([{ progress: 0, stage: 'searching', methodState: { done: {} } }])
    answer.resolve(album)
    await done
  })

  it('puts the row on hold to start again by itself, instead of failing it', async () => {
    const w = await world({ albumLookup: () => Promise.reject(new AppError('SERVICE_BUSY', 'musicbrainz.org is busy (HTTP 503)')) })
    const refused = await failure(w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watched().report, noAbort))
    expect(refused.code).toBe('serviceRefused')
    expect(refused.retryAfterMs).toBe(CATALOG_BUSY_RETRY_MS)
    expect(w.ytdlp()).toEqual([])
  })

  it('stops waiting for the album when the download is paused or cancelled', async () => {
    const asked = Promise.withResolvers<AbortSignal | undefined>()
    const w = await world({
      albumLookup: (_id, signal) => {
        asked.resolve(signal)
        const left = Promise.withResolvers<AlbumView>()
        signal?.addEventListener('abort', () => left.reject(new AppError('CANCELLED', 'No longer needed')))
        return left.promise
      }
    })
    const stop = new AbortController()
    const done = w.fetcher.fetch(w.queue([NUMB.id], release('vid-numb')), watched().report, stop.signal)
    expect(await asked.promise).toBe(stop.signal)
    stop.abort()
    expect(isAbortError(await done.catch((error: unknown) => error))).toBe(true)
  })
})

describe('continuing after a restart', () => {
  async function interrupted(options: Options = {}) {
    const w = await world(options)
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'a' }, { recordingId: NUMB.id, videoId: 'b' }]))
    const [first, second] = job.items
    const dir = w.stage(job)
    await mkdir(dir, { recursive: true })
    const donePath = join(dir, `${first!.itemId}.m4a`)
    return { w, job, first: first!, second: second!, dir, donePath }
  }

  it('skips the songs that finished and fetches the next one', async () => {
    const { w, job, first, second, donePath } = await interrupted()
    await writeFile(donePath, 'finished before the restart')
    const resumed = { ...job, methodState: { done: { [first.itemId]: donePath } } }
    const files = await w.fetcher.fetch(resumed, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['b'])
    expect(files.map((file) => file.itemId)).toEqual([first.itemId, second.itemId])
    expect(await readFile(donePath, 'utf8')).toBe('finished before the restart')
  })

  it('continues the progress where it was instead of going back to zero', async () => {
    const { w, job, first, donePath } = await interrupted()
    await writeFile(donePath, 'x')
    const { reports, report } = watched()
    await w.fetcher.fetch({ ...job, methodState: { done: { [first.itemId]: donePath } } }, report, noAbort)
    expect(Math.min(...reports.map((r) => r.progress))).toBeGreaterThanOrEqual(0.5)
    expect(reports.at(-1)?.progress).toBe(1)
  })

  it('starts the song that was in progress again from its beginning, dropping what was half downloaded', async () => {
    const { w, job, first, second, dir, donePath } = await interrupted({
      ytdlp: (_video, call) => {
        const stem = argAfter(call.args, '-o')!.replace('.%(ext)s', '')
        return { effect: () => touch(`${stem}.m4a`) }
      }
    })
    await writeFile(donePath, 'x')
    const partial = join(dir, `${second.itemId}.raw.m4a.part`)
    await writeFile(partial, 'half')
    await w.fetcher.fetch({ ...job, methodState: { done: { [first.itemId]: donePath } } }, watched().report, noAbort)
    expect(w.ytdlp()).toHaveLength(1)
    await expect(stat(partial)).rejects.toThrow()
  })

  it('fetches a finished song again when its file is gone', async () => {
    const { w, job, first } = await interrupted()
    const gone = join(w.stage(job), 'deleted-by-someone.m4a')
    await w.fetcher.fetch({ ...job, methodState: { done: { [first.itemId]: gone } } }, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['a', 'b'])
  })

  it('starts from the first song when the saved state is not ours', async () => {
    const { w, job } = await interrupted()
    await w.fetcher.fetch({ ...job, methodState: 'garbage' }, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['a', 'b'])
  })

  it('a stopped download keeps what it finished, and the next start continues from there', async () => {
    const started = Promise.withResolvers<void>()
    const controller = new AbortController()
    let stopping = true
    const w = await world({
      ytdlp: (videoId, call) => {
        if (videoId !== 'b' || !stopping) {
          const stem = argAfter(call.args, '-o')!.replace('.%(ext)s', '')
          return { effect: () => touch(`${stem}.m4a`) }
        }
        started.resolve()
        return { stdout: [progressLine(100, 1000)], hang: true }
      }
    })
    const job = w.queue([FAINT.id, NUMB.id], withTracks([{ recordingId: FAINT.id, videoId: 'a' }, { recordingId: NUMB.id, videoId: 'b' }]))
    const { reports, report } = watched()
    const running = w.fetcher.fetch(job, report, controller.signal)
    await started.promise
    controller.abort()
    const error = await running.then(
      () => undefined,
      (e: unknown) => e
    )
    expect(isAbortError(error)).toBe(true)
    const saved = reports.at(-1)?.methodState
    expect(saved).toEqual({ done: { [job.items[0]!.itemId]: join(w.stage(job), `${job.items[0]!.itemId}.m4a`) } })

    stopping = false
    await w.fetcher.fetch({ ...job, methodState: saved }, watched().report, noAbort)
    expect(w.ytdlp().map(videoOf)).toEqual(['a', 'b', 'b'])
  })

  it('does not start anything when it is already stopped', async () => {
    const w = await world()
    const controller = new AbortController()
    controller.abort()
    const error = await w.fetcher.fetch(w.queue([NUMB.id], release('v')), watched().report, controller.signal).then(
      () => undefined,
      (e: unknown) => e
    )
    expect(isAbortError(error)).toBe(true)
    expect(w.calls).toEqual([])
  })
})

describe('discarding a download', () => {
  it('removes everything it staged', async () => {
    const w = await world()
    const job = w.queue([NUMB.id], release('v'))
    await w.fetcher.fetch(job, watched().report, noAbort)
    await w.fetcher.discard(job)
    await expect(stat(w.stage(job))).rejects.toThrow()
  })

  it('is fine when nothing was ever staged', async () => {
    const w = await world()
    await expect(w.fetcher.discard(w.queue([NUMB.id], release('v')))).resolves.toBeUndefined()
  })
})

describe('matching, as Grab uses it', () => {
  it('finds the video for a track on its album', async () => {
    const w = await world()
    await expect(w.fetcher.match({ artist: 'Linkin Park', title: 'Numb', album: 'Meteora', durationSeconds: 187 })).resolves.toEqual({
      videoId: 'kXYiU_JCYtU',
      title: 'Numb',
      durationSeconds: 188
    })
  })

  it('answers null for a track that is not there', async () => {
    const w = await world()
    await expect(w.fetcher.match({ artist: 'Linkin Park', title: 'Numb', album: '', durationSeconds: 400 })).resolves.toBeNull()
  })
})
