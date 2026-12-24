import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { bytes, debridDeps, debridJob, fakeCdn, fakeClock, insertDownload, recorder, workDir } from '@test/helpers/debrid-harness'
import { fixture, replay, type Replay, type ReplayStep } from '@test/helpers/http'
import { MethodFailure } from '../downloads/types'
import { createDebridService, type DebridOptions } from './index'

const API = 'https://api.alldebrid.com'
const ID = '123456'
const DL = 'https://x1.debrid.it/dl/abcdefgh12/Dune.Part.Two.2024.1080p.mkv'
const MOVIE = bytes(3400, 9)
const RELATIVE = 'Dune.Part.Two.2024.1080p/Dune.Part.Two.2024.1080p.mkv'

const json = (name: string) => fixture('debrid', name)
const post = (path: string, name?: string, extra: Partial<ReplayStep> = {}): ReplayStep => ({
  url: `${API}${path}`,
  method: 'POST',
  ...(name ? { body: json(name) } : {}),
  ...extra
})
/** Every download starts by counting what the account already holds (the 1000-torrent cap). */
const accountOf = (count: number): ReplayStep =>
  post('/v4.1/magnet/status', undefined, { body: { status: 'success', data: { magnets: Array.from({ length: count }, (_, i) => ({ id: 9000 + i })) } } })
const upload = (name = 'ad-upload-not-ready.json') => post('/v4/magnet/upload', name)
const status = (name: string) => post('/v4.1/magnet/status', name)
const files = post('/v4/magnet/files', 'ad-files.json')
const unlock = post('/v4/link/unlock', 'ad-unlock.json')

function harness(steps: ReplayStep[], cdnFiles: Record<string, Uint8Array> = { [DL]: MOVIE }, extra: DebridOptions = {}) {
  const script = replay(steps)
  const { deps, db, settings } = debridDeps(script, 'alldebrid')
  insertDownload(db)
  const clock = fakeClock()
  const cdn = fakeCdn(cdnFiles)
  const service = createDebridService(deps, { fetch: cdn.fetch, sleep: clock.sleep, now: clock.now, pollMs: 10_000, delayedPollMs: 3000, settleMs: 0, chunkBytes: 1024, retries: 2, ...extra })
  return { script, service, db, settings, cdn, clock, dir: workDir() }
}

const failureOf = async (promise: Promise<unknown>): Promise<MethodFailure> => {
  const error = await promise.then(
    () => null,
    (e: unknown) => e
  )
  expect(error).toBeInstanceOf(MethodFailure)
  return error as MethodFailure
}

const never = () => new AbortController().signal
const movie = (dir: string, over: Parameters<typeof debridJob>[1] = {}) => debridJob(dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 0 }], ...over })

describe('AllDebrid key check', () => {
  it('accepts a premium key, stores it and the account', async () => {
    const h = harness([{ url: `${API}/v4/user`, body: json('ad-user.json') }])
    const result = await h.service.checkKey('alldebrid', ' KEY999 ')
    expect(result).toMatchObject({ ok: true, username: 'marie' })
    expect(h.script.requests[0]!.headers!.authorization).toBe('Bearer KEY999')
    expect(h.settings.secret('debridKey')).toBe('KEY999')
    const { debrid } = h.settings.get()
    expect(debrid.service).toBe('alldebrid')
    expect(debrid.account).toMatchObject({ username: 'marie' })
    expect(debrid.account!.premiumUntil).toMatch(/^2100-|^2099-/)
    h.script.assertDone()
  })

  it('says badKey for a refused key and stores nothing', async () => {
    const h = harness([{ url: `${API}/v4/user`, body: json('ad-error-bad-key.json') }])
    h.settings.setSecret('debridKey', null)
    expect(await h.service.checkKey('alldebrid', 'nope')).toEqual({ ok: false, reason: 'badKey' })
    expect(h.settings.secret('debridKey')).toBeNull()
    expect(h.settings.get().debrid.account).toBeNull()
  })

  it('says expired for a free account and stores nothing', async () => {
    const h = harness([{ url: `${API}/v4/user`, body: json('ad-user-free.json') }])
    h.settings.setSecret('debridKey', null)
    expect(await h.service.checkKey('alldebrid', 'KEY')).toEqual({ ok: false, reason: 'expired' })
    expect(h.settings.secret('debridKey')).toBeNull()
  })

  it('says network when the service cannot be reached', async () => {
    const h = harness([{ url: `${API}/v4/user`, fail: new Error('offline') }])
    expect(await h.service.checkKey('alldebrid', 'KEY')).toEqual({ ok: false, reason: 'network' })
  })
})

describe('AllDebrid download', () => {
  it('runs upload → wait → list files → unlock → download, and tells the bar both halves', async () => {
    const h = harness([accountOf(0), upload(), status('ad-status-downloading.json'), status('ad-status-ready.json'), files, unlock])
    const rec = recorder()
    const result = await h.service.fetch(movie(h.dir, { items: [{ itemId: 7, kind: 'movie', fileIndex: 0 }] }), rec.report, never())

    expect(result).toEqual([{ itemId: 7, path: join(h.dir, RELATIVE) }])
    expect(Buffer.compare(readFileSync(result[0]!.path), MOVIE)).toBe(0)
    h.script.assertDone()

    const uploadReq = h.script.requests[1]!
    expect(uploadReq.body).toBe(new URLSearchParams({ 'magnets[]': 'magnet:?xt=urn:btih:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00' }).toString())
    expect(uploadReq.headers!['content-type']).toBe('application/x-www-form-urlencoded')
    expect(uploadReq.headers!.authorization).toBe('Bearer KEY123')
    expect(h.script.requests[2]!.body).toBe(`id=${ID}`)
    expect(h.script.requests.at(-1)!.body).toBe(new URLSearchParams({ link: 'https://alldebrid.com/f/aaaa' }).toString())

    const remote = rec.reports.filter((r) => r.stage === 'toService')
    expect(remote).toHaveLength(1)
    expect(remote[0]!.progress).toBeCloseTo(0.25) // half of the service's half
    const local = rec.reports.filter((r) => r.stage === 'downloading' || (r.stage === 'resolving' && r.progress >= 0.5))
    expect(local[0]!.progress).toBe(0.5)
    expect(local.at(-1)!.progress).toBe(1)
    for (let i = 1; i < rec.reports.length; i++) expect(rec.reports[i]!.progress).toBeGreaterThanOrEqual(rec.reports[i - 1]!.progress)
    expect(rec.last!.methodState).toMatchObject({ service: 'alldebrid', remoteId: ID, cached: false })

    const row = h.db.prepare('SELECT download_id, infohash, finished_at, removed_at FROM debrid_torrents WHERE remote_id = ?').get(ID) as Record<string, unknown>
    expect(row).toMatchObject({ download_id: 1, infohash: 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00', removed_at: null })
    expect(row.finished_at).toBeTypeOf('string')
  })

  it('shows one 0–100 % download when the service already had the torrent', async () => {
    const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files, unlock])
    const rec = recorder()
    await h.service.fetch(movie(h.dir), rec.report, never())
    expect(rec.reports.some((r) => r.stage === 'toService')).toBe(false)
    expect(rec.reports.find((r) => r.stage === 'resolving')!.progress).toBe(0)
    expect(rec.last!.progress).toBe(1)
    expect(rec.last!.methodState).toMatchObject({ cached: true })
  })

  it('flattens the file tree in order, and downloads the file the item points at', async () => {
    const srt = 'https://x1.debrid.it/dl/srt/en.srt'
    const subtitle = bytes(10, 3)
    const h = harness(
      [accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files, post('/v4/link/unlock', undefined, { body: { ...JSON.parse(json('ad-unlock.json')), data: { link: srt, filesize: 10 } } })],
      { [srt]: subtitle }
    )
    const result = await h.service.fetch(debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }] }), recorder().report, never())
    expect(result).toEqual([{ itemId: 1, path: join(h.dir, 'Dune.Part.Two.2024.1080p/Subs/en.srt') }])
    expect(h.script.requests.at(-1)!.body).toBe(new URLSearchParams({ link: 'https://alldebrid.com/f/bbbb' }).toString())
  })

  it('picks the biggest real media file when no index is known', async () => {
    const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files, unlock])
    await h.service.fetch(debridJob(h.dir), recorder().report, never())
    expect(h.script.requests.at(-1)!.body).toBe(new URLSearchParams({ link: 'https://alldebrid.com/f/aaaa' }).toString())
  })

  it('follows a delayed link until the service has generated it', async () => {
    const h = harness([
      accountOf(0),
      upload('ad-upload-ready.json'),
      status('ad-status-ready.json'),
      files,
      post('/v4/link/unlock', 'ad-unlock-delayed.json'),
      post('/v4/link/delayed', 'ad-delayed-wait.json'),
      post('/v4/link/delayed', 'ad-delayed-done.json')
    ])
    const result = await h.service.fetch(movie(h.dir), recorder().report, never())
    expect(Buffer.compare(readFileSync(result[0]!.path), MOVIE)).toBe(0)
    h.script.assertDone()
    expect(h.script.requests.at(-1)!.body).toBe('id=2277564')
    expect(h.clock.now() - Date.parse('2026-10-20T10:00:00Z')).toBeGreaterThanOrEqual(3000)
  })

  it('uploads the .torrent file as multipart when the release has no magnet', async () => {
    const torrent = bytes(300, 2)
    const h = harness([
      accountOf(0),
      { url: 'https://tracker.example.invalid/dl/1.torrent', body: torrent },
      post('/v4/magnet/upload/file', 'ad-upload-file.json'),
      status('ad-status-ready.json'),
      files,
      unlock
    ])
    const base = debridJob(h.dir).release
    if (base.source !== 'torrent') throw new Error('fixture')
    await h.service.fetch(movie(h.dir, { release: { ...base, magnet: null, torrentUrl: 'https://tracker.example.invalid/dl/1.torrent' } }), recorder().report, never())
    const req = h.script.requests[2]!
    const type = req.headers!['content-type']!
    expect(type).toMatch(/^multipart\/form-data; boundary=.+/)
    const boundary = type.split('boundary=')[1]!
    const body = Buffer.from(req.body as Uint8Array)
    expect(body.includes(Buffer.from(`--${boundary}\r\n`))).toBe(true)
    expect(body.includes(Buffer.from('name="files[]"'))).toBe(true)
    expect(body.includes(Buffer.from(torrent))).toBe(true)
    expect(body.subarray(-(boundary.length + 8)).toString()).toBe(`\r\n--${boundary}--\r\n`)
  })

  // Reported in 0.1.5: "Final Fantasy: The Spirits Within (2001)" from YTS failed in under a second with noSource,
  // because the YTS mirror answers 403 (anti-bot page) for the .torrent although the hash is known.
  it('adds the release by its hash, with open trackers, when the site refuses the torrent file', async () => {
    const url = 'https://yts.example.invalid/torrent/download/C0FFEE'
    const h = harness([accountOf(0), { url, status: 403, headers: { 'content-type': 'text/html' }, body: '<html>Just a moment…</html>' }, upload(), status('ad-status-ready.json'), files, unlock])
    const base = debridJob(h.dir).release
    if (base.source !== 'torrent') throw new Error('fixture')
    await h.service.fetch(movie(h.dir, { release: { ...base, magnet: null, torrentUrl: url } }), recorder().report, never())
    h.script.assertDone()
    const sent = new URLSearchParams(h.script.requests[2]!.body as string).get('magnets[]')!
    expect(sent).toMatch(/^magnet:\?xt=urn:btih:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00&dn=Test\.1080p&tr=/)
    expect(new URLSearchParams(sent.slice('magnet:?'.length)).getAll('tr')).toContain('udp://tracker.opentrackr.org:1337/announce')
  })

  it('adds the release by its hash when the torrent file cannot be reached at all', async () => {
    const url = 'https://yts.example.invalid/torrent/download/C0FFEE'
    const h = harness([accountOf(0), { url, fail: new Error('ECONNRESET') }, upload(), status('ad-status-ready.json'), files, unlock])
    const base = debridJob(h.dir).release
    if (base.source !== 'torrent') throw new Error('fixture')
    await h.service.fetch(movie(h.dir, { release: { ...base, magnet: null, torrentUrl: url } }), recorder().report, never())
    h.script.assertDone()
  })

  it('gives a private release refused by its site a bare hash, never a public tracker', async () => {
    const url = 'https://private.example.invalid/dl/1.torrent'
    const h = harness([accountOf(0), { url, status: 403, body: 'no' }, upload(), status('ad-status-ready.json'), files, unlock])
    const base = debridJob(h.dir).release
    if (base.source !== 'torrent') throw new Error('fixture')
    await h.service.fetch(movie(h.dir, { release: { ...base, magnet: null, torrentUrl: url, private: true } }), recorder().report, never())
    expect(new URLSearchParams(h.script.requests[2]!.body as string).get('magnets[]')).toBe('magnet:?xt=urn:btih:c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00&dn=Test.1080p')
  })

  it('still says noSource when the site refuses the torrent file and the hash is unknown', async () => {
    const url = 'https://yts.example.invalid/torrent/download/C0FFEE'
    const h = harness([accountOf(0), { url, status: 403, body: 'no' }])
    const base = debridJob(h.dir).release
    if (base.source !== 'torrent') throw new Error('fixture')
    expect((await failureOf(h.service.fetch(movie(h.dir, { release: { ...base, magnet: null, torrentUrl: url, infohash: null } }), recorder().report, never()))).code).toBe('noSource')
  })

  it('resumes from methodState without uploading again, and skips files already complete', async () => {
    const h = harness([status('ad-status-ready.json'), files])
    const dest = join(h.dir, RELATIVE)
    await mkdir(join(dest, '..'), { recursive: true })
    await writeFile(dest, MOVIE)
    const result = await h.service.fetch(movie(h.dir, { methodState: { v: 1, service: 'alldebrid', remoteId: ID, cached: false } }), recorder().report, never())
    expect(result[0]!.path).toBe(dest)
    h.script.assertDone()
    expect(h.cdn.requests).toHaveLength(0)
  })

  it('uploads again, once, when the torrent vanished from the account while the app was closed', async () => {
    const h = harness([
      post('/v4.1/magnet/status', undefined, { body: { status: 'success', data: { magnets: [] } } }),
      accountOf(0),
      upload('ad-upload-ready.json'),
      status('ad-status-ready.json'),
      files,
      unlock
    ])
    const result = await h.service.fetch(movie(h.dir, { methodState: { v: 1, service: 'alldebrid', remoteId: '777', cached: false } }), recorder().report, never())
    expect(result).toHaveLength(1)
    h.script.assertDone()
  })

  it('waits when the account has too many active torrents, then uploads', async () => {
    const h = harness([accountOf(0), post('/v4/magnet/upload', 'ad-error-too-many-active.json'), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files, unlock])
    await h.service.fetch(movie(h.dir), recorder().report, never())
    h.script.assertDone()
    expect(h.clock.now() - Date.parse('2026-10-20T10:00:00Z')).toBeGreaterThanOrEqual(10_000)
  })

  it('clears the oldest finished torrents first when the account is close to its 1000-torrent cap', async () => {
    const h = harness([
      accountOf(951),
      post('/v4/magnet/delete', 'ad-delete.json'),
      post('/v4/magnet/delete', 'ad-delete.json'),
      upload('ad-upload-ready.json'),
      status('ad-status-ready.json'),
      files,
      unlock
    ])
    const insert = h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, added_at, finished_at) VALUES ('alldebrid', ?, ?, ?)")
    insert.run('B', '2026-09-02T00:00:00.000Z', '2026-09-02T01:00:00.000Z')
    insert.run('A', '2026-09-01T00:00:00.000Z', '2026-09-01T01:00:00.000Z')
    insert.run('C', '2026-09-03T00:00:00.000Z', '2026-09-03T01:00:00.000Z')
    insert.run('UNFINISHED', '2026-08-01T00:00:00.000Z', null)
    await h.service.fetch(movie(h.dir), recorder().report, never())
    h.script.assertDone()
    expect(h.script.requests[1]!.body).toBe('id=A')
    expect(h.script.requests[2]!.body).toBe('id=B')
    const removed = h.db.prepare('SELECT remote_id FROM debrid_torrents WHERE removed_at IS NOT NULL ORDER BY remote_id').all()
    expect(removed).toEqual([{ remote_id: 'A' }, { remote_id: 'B' }])
  })

  it('leaves the account alone while it has room', async () => {
    const h = harness([accountOf(949), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files, unlock])
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, added_at, finished_at) VALUES ('alldebrid', 'A', '2026-09-01T00:00:00.000Z', '2026-09-01T01:00:00.000Z')").run()
    await h.service.fetch(movie(h.dir), recorder().report, never())
    h.script.assertDone()
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM debrid_torrents WHERE removed_at IS NOT NULL').get()).toEqual({ n: 0 })
  })

  describe('failures', () => {
    const run = (h: ReturnType<typeof harness>) => h.service.fetch(movie(h.dir), recorder().report, never())

    it('subscriptionEnded when the account is not premium any more', async () => {
      const h = harness([accountOf(0), post('/v4/magnet/upload', 'ad-error-premium.json')])
      expect((await failureOf(run(h))).code).toBe('subscriptionEnded')
    })

    it('serviceRefused when the key is rejected mid-download', async () => {
      const h = harness([accountOf(0), upload('ad-upload-ready.json'), post('/v4.1/magnet/status', 'ad-error-bad-key.json')])
      expect((await failureOf(run(h))).code).toBe('serviceRefused')
    })

    it('noSource for a magnet the service says is invalid', async () => {
      const h = harness([accountOf(0), upload('ad-upload-invalid.json')])
      expect((await failureOf(run(h))).code).toBe('noSource')
    })

    it('noSource when the service gave up after 20 minutes without a start', async () => {
      const h = harness([accountOf(0), upload(), status('ad-status-timeout.json')])
      expect((await failureOf(run(h))).code).toBe('noSource')
    })

    it('serviceRefused for any other failed status, such as a file that is too big', async () => {
      const h = harness([accountOf(0), upload(), status('ad-status-too-big.json')])
      expect((await failureOf(run(h))).code).toBe('serviceRefused')
    })

    it('noSource when nothing starts for ten minutes, and says when it will give up', async () => {
      const idle = { status: 'success', data: { magnets: [{ id: 123456, statusCode: 0, size: 3500, downloaded: 0 }] } }
      const h = harness([accountOf(0), upload(), ...Array.from({ length: 200 }, () => post('/v4.1/magnet/status', undefined, { body: idle }))])
      const rec = recorder()
      expect((await failureOf(h.service.fetch(movie(h.dir), rec.report, never()))).code).toBe('noSource')
      expect(h.script.requests.length).toBeLessThan(70) // 10 s polls: ten minutes, not AllDebrid's own twenty
      const waiting = rec.reports.filter((r) => r.stage === 'connecting' && r.giveUpAt !== undefined)
      expect(waiting.length).toBeGreaterThan(0)
      // One deadline for the whole wait, ten minutes after the service first said it had nothing.
      expect(new Set(waiting.map((r) => r.giveUpAt)).size).toBe(1)
    })

    it('noSource when the service stops at 80% for twenty minutes, with the countdown only once it stands still', async () => {
      const at = (downloaded: number) => post('/v4.1/magnet/status', undefined, { body: { status: 'success', data: { magnets: [{ id: 123456, statusCode: 1, size: 1000, downloaded }] } } })
      const h = harness([accountOf(0), upload(), at(400), at(800), ...Array.from({ length: 300 }, () => at(800))])
      const rec = recorder()
      expect((await failureOf(h.service.fetch(movie(h.dir), rec.report, never()))).code).toBe('noSource')
      const polls = h.script.requests.filter((r) => r.url.includes('/magnet/status')).length
      expect(polls).toBeGreaterThan(115) // 10 s polls: twenty minutes after the last growth
      expect(polls).toBeLessThan(130)
      expect(rec.reports.filter((r) => r.stage === 'toService').slice(0, 6).every((r) => r.giveUpAt === undefined)).toBe(true)
      expect(new Set(rec.reports.filter((r) => r.giveUpAt !== undefined).map((r) => r.giveUpAt)).size).toBe(1)
    })

    it('noSource when a wanted file index is not in the torrent', async () => {
      const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files])
      expect((await failureOf(h.service.fetch(movie(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 42 }] }), recorder().report, never()))).code).toBe('noSource')
    })

    it('noSource when the delayed link cannot be generated', async () => {
      const h = harness([
        accountOf(0),
        upload('ad-upload-ready.json'),
        status('ad-status-ready.json'),
        files,
        post('/v4/link/unlock', 'ad-unlock-delayed.json'),
        post('/v4/link/delayed', undefined, { body: { status: 'success', data: { status: 3 } } })
      ])
      expect((await failureOf(run(h))).code).toBe('noSource')
    })

    it('network when the service cannot be reached', async () => {
      const h = harness([accountOf(0), { url: `${API}/v4/magnet/upload`, method: 'POST', fail: new Error('offline') }])
      expect((await failureOf(run(h))).code).toBe('network')
    })

    it('serviceRefused when the download link is refused', async () => {
      const refusing = fakeCdn({ [DL]: MOVIE }, { statusAt: () => 403 })
      const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), files, unlock], undefined, { fetch: refusing.fetch })
      expect((await failureOf(run(h))).code).toBe('serviceRefused')
    })

    it('serviceRefused when no key is stored', async () => {
      const script = replay([])
      const { deps, db } = debridDeps(script, 'alldebrid', null)
      insertDownload(db)
      const service = createDebridService(deps, { fetch: fakeCdn({}).fetch, sleep: fakeClock().sleep })
      expect((await failureOf(service.fetch(movie(workDir()), recorder().report, never()))).code).toBe('serviceRefused')
    })
  })

  it('stops on abort with an AbortError, keeps the torrent on the account and does not mark it finished', async () => {
    const controller = new AbortController()
    let sleeps = 0
    const h = harness([accountOf(0), upload(), status('ad-status-downloading.json')], undefined, {
      sleep: async () => {
        if (++sleeps === 1) controller.abort()
      }
    })
    const error = await h.service.fetch(movie(h.dir), recorder().report, controller.signal).catch((e: unknown) => e)
    expect((error as Error).name).toBe('AbortError')
    h.script.assertDone()
    const row = h.db.prepare('SELECT finished_at, removed_at FROM debrid_torrents WHERE remote_id = ?').get(ID) as Record<string, unknown>
    expect(row).toEqual({ finished_at: null, removed_at: null })
  })

  it('resumes a half-downloaded file with Range requests instead of starting over', async () => {
    const h = harness([status('ad-status-ready.json'), files, unlock])
    const dest = join(h.dir, RELATIVE)
    const partial = Buffer.alloc(MOVIE.length)
    partial.set(MOVIE.subarray(0, 2048))
    await mkdir(join(dest, '..'), { recursive: true })
    await writeFile(`${dest}.part`, partial)
    h.db.prepare("INSERT INTO http_parts (download_id, url, file_path, total_bytes, done_ranges, updated_at) VALUES (1, ?, ?, ?, '[[0,2048]]', 'now')").run(DL, dest, MOVIE.length)

    const result = await h.service.fetch(movie(h.dir, { methodState: { v: 1, service: 'alldebrid', remoteId: ID, cached: true } }), recorder().report, never())
    expect(Buffer.compare(readFileSync(result[0]!.path), MOVIE)).toBe(0)
    const asked = h.cdn.requests.filter((r) => r.from !== undefined && r.to !== undefined && r.to > 0)
    expect(asked.length).toBeGreaterThan(0)
    expect(Math.min(...asked.map((r) => r.from!))).toBe(2048)
    expect(existsSync(`${dest}.part`)).toBe(false)
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM http_parts').get()).toEqual({ n: 0 })
  })
})

describe('AllDebrid season packs', () => {
  const FOLDER = 'Show.S02.1080p.WEB-DL'
  /** The pack as AllDebrid lists it: episode 4 is by far the biggest file, there is no episode 5. */
  const PACK: [string, number][] = [
    [`${FOLDER}.S02E01.mkv`, 1500],
    [`${FOLDER}.S02E02.mkv`, 1600],
    [`${FOLDER}.S02E03.mkv`, 1550],
    [`${FOLDER}.S02E04.mkv`, 4000],
    ['Show.S02.nfo', 2]
  ]
  const linkOf = (n: number) => `https://alldebrid.com/f/ep${n}`
  const cdnUrl = (n: number) => `https://x1.debrid.it/dl/ep${n}/${PACK[n]![0]}`
  const packFiles = post('/v4/magnet/files', undefined, {
    body: { status: 'success', data: { magnets: [{ id: ID, files: [{ n: FOLDER, e: PACK.map(([name, size], n) => ({ n: name, s: size, l: linkOf(n) })) }] }] } }
  })
  const unlockEpisode = (n: number) =>
    post('/v4/link/unlock', undefined, { body: { status: 'success', data: { link: cdnUrl(n), filesize: PACK[n]![1] } } })
  const cdnFiles = Object.fromEntries(PACK.map(([, size], n) => [cdnUrl(n), bytes(size, n)]))
  const episode = (itemId: number, number: number) => ({ itemId, kind: 'episode' as const, title: `Episode ${number}`, season: 2, episode: number, fileIndex: null })
  const unlocked = (script: Replay) => script.requests.filter((r) => r.url.endsWith('/v4/link/unlock')).map((r) => new URLSearchParams(r.body as string).get('link'))

  it('takes only the wanted episode from a pack, not its biggest file, and leaves the rest on the service', async () => {
    const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), packFiles, unlockEpisode(1)], cdnFiles)
    const result = await h.service.fetch(debridJob(h.dir, { media: 'tv', items: [episode(5, 2)] }), recorder().report, never())
    expect(result).toEqual([{ itemId: 5, path: join(h.dir, FOLDER, PACK[1]![0]) }])
    expect(Buffer.compare(readFileSync(result[0]!.path), bytes(1600, 1))).toBe(0)
    expect(unlocked(h.script)).toEqual([linkOf(1)])
    expect(h.cdn.requests.every((r) => r.url === cdnUrl(1))).toBe(true)
    expect(readdirSync(join(h.dir, FOLDER))).toEqual([PACK[1]![0]])
    h.script.assertDone()
  })

  it('takes every wanted episode of one pack, one file each', async () => {
    const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), packFiles, unlockEpisode(0), unlockEpisode(2), unlockEpisode(3)], cdnFiles)
    const result = await h.service.fetch(debridJob(h.dir, { media: 'tv', items: [episode(1, 1), episode(2, 3), episode(3, 4)] }), recorder().report, never())
    const wanted = [0, 2, 3]
    expect(result.map((f) => f.itemId)).toEqual([1, 2, 3])
    result.forEach((f, i) => expect(Buffer.compare(readFileSync(f.path), bytes(PACK[wanted[i]!]![1], wanted[i]!))).toBe(0))
    expect(unlocked(h.script)).toEqual(wanted.map(linkOf))
    expect(readdirSync(join(h.dir, FOLDER)).sort()).toEqual(wanted.map((n) => PACK[n]![0]).sort())
    h.script.assertDone()
  })

  it('fails clearly for the episode the pack lacks, before downloading anything', async () => {
    const h = harness([accountOf(0), upload('ad-upload-ready.json'), status('ad-status-ready.json'), packFiles], cdnFiles)
    const error = await failureOf(h.service.fetch(debridJob(h.dir, { media: 'tv', items: [episode(1, 1), episode(2, 5)] }), recorder().report, never()))
    expect(error.code).toBe('noSource')
    expect(error.message).toBe('The torrent has no file for S02E05 "Episode 5"')
    expect(h.cdn.requests).toEqual([])
    expect(existsSync(join(h.dir, FOLDER))).toBe(false)
  })
})

describe('AllDebrid discard and cleanup', () => {
  it('discard removes the remote torrent, the partial files and the saved ranges', async () => {
    const h = harness([post('/v4/magnet/delete', 'ad-delete.json')])
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, download_id, added_at) VALUES ('alldebrid', ?, 1, '2026-10-20T00:00:00Z')").run(ID)
    const part = join(h.dir, 'x', 'a.mkv')
    await mkdir(join(part, '..'), { recursive: true })
    await writeFile(`${part}.part`, 'partial')
    h.db.prepare("INSERT INTO http_parts (download_id, url, file_path, total_bytes, done_ranges, updated_at) VALUES (1, 'u', ?, 10, '[[0,5]]', 'now')").run(part)
    await h.service.discard(movie(h.dir, { methodState: { v: 1, service: 'alldebrid', remoteId: ID, cached: false } }))
    expect(existsSync(h.dir)).toBe(false)
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM http_parts').get()).toEqual({ n: 0 })
    expect((h.db.prepare('SELECT removed_at FROM debrid_torrents').get() as { removed_at: string | null }).removed_at).toBeTypeOf('string')
    expect(h.script.requests[0]!.body).toBe(`id=${ID}`)
    h.script.assertDone()
  })

  it('discard treats a torrent already gone from the account as removed', async () => {
    const h = harness([post('/v4/magnet/delete', 'ad-error-invalid-id.json')])
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, download_id, added_at) VALUES ('alldebrid', ?, 1, '2026-10-20T00:00:00Z')").run(ID)
    await h.service.discard(movie(h.dir, { methodState: { v: 1, service: 'alldebrid', remoteId: ID, cached: false } }))
    expect((h.db.prepare('SELECT removed_at FROM debrid_torrents').get() as { removed_at: string | null }).removed_at).toBeTypeOf('string')
  })

  it('discard still cleans locally when the service cannot be reached; the cleanup retries later', async () => {
    const h = harness([{ url: `${API}/v4/magnet/delete`, method: 'POST', fail: new Error('offline') }])
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, download_id, added_at) VALUES ('alldebrid', ?, 1, '2026-10-20T00:00:00Z')").run(ID)
    await h.service.discard(movie(h.dir, { methodState: { v: 1, service: 'alldebrid', remoteId: ID, cached: false } }))
    expect(existsSync(h.dir)).toBe(false)
    expect((h.db.prepare('SELECT removed_at FROM debrid_torrents').get() as { removed_at: string | null }).removed_at).toBeNull()
  })

  it('cleanup removes the account torrents older than a month, and only those of the chosen service', async () => {
    const h = harness([post('/v4/magnet/delete', 'ad-delete.json'), post('/v4/magnet/delete', 'ad-error-invalid-id.json')])
    const insert = h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, added_at) VALUES (?, ?, ?)")
    insert.run('alldebrid', 'OLD1', '2026-09-01T00:00:00.000Z')
    insert.run('alldebrid', 'OLD2', '2026-09-15T00:00:00.000Z')
    insert.run('alldebrid', 'NEW', '2026-10-10T00:00:00.000Z')
    insert.run('realdebrid', 'OTHER', '2026-01-01T00:00:00.000Z')
    await h.service.cleanup()
    const rows = h.db.prepare('SELECT remote_id, removed_at FROM debrid_torrents ORDER BY remote_id').all() as { remote_id: string; removed_at: string | null }[]
    expect(rows.map((r) => [r.remote_id, r.removed_at !== null])).toEqual([['NEW', false], ['OLD1', true], ['OLD2', true], ['OTHER', false]])
    h.script.assertDone()
  })
})
