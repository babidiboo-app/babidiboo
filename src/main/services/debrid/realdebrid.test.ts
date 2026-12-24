import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { bytes, debridDeps, debridJob, fakeCdn, fakeClock, insertDownload, recorder, workDir } from '@test/helpers/debrid-harness'
import { fixture, replay, type ReplayStep } from '@test/helpers/http'
import { CopyQuestion, MethodFailure } from '../downloads/types'
import { createDebridService, type DebridOptions } from './index'

const API = 'https://api.real-debrid.com/rest/1.0'
const ID = 'R7XYZ123ABC'
const DL = 'https://42.download.real-debrid.com/d/ABCDEFGH2/The.Bear.S03E02.1080p.mkv'
const E02 = bytes(1200, 5)
const RELATIVE = 'The.Bear.S03.1080p/The.Bear.S03E02.1080p.mkv'

const json = (name: string) => fixture('debrid', name)
const info = (name: string): ReplayStep => ({ url: `${API}/torrents/info/${ID}`, body: json(name) })
const add: ReplayStep = { url: `${API}/torrents/addMagnet`, method: 'POST', status: 201, body: json('rd-add-magnet.json') }
const select: ReplayStep = { url: `${API}/torrents/selectFiles/${ID}`, method: 'POST', status: 204 }
const unrestrict: ReplayStep = { url: `${API}/unrestrict/link`, method: 'POST', body: json('rd-unrestrict.json') }

function harness(steps: ReplayStep[], files: Record<string, Uint8Array> = { [DL]: E02 }, extra: DebridOptions = {}) {
  const script = replay(steps)
  const { deps, db, settings } = debridDeps(script)
  insertDownload(db)
  const clock = fakeClock()
  const cdn = fakeCdn(files)
  const service = createDebridService(deps, { fetch: cdn.fetch, sleep: clock.sleep, now: clock.now, pollMs: 10_000, settleMs: 1500, chunkBytes: 512, retries: 2, ...extra })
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

describe('Real-Debrid key check', () => {
  it('accepts a premium key, stores it and the account', async () => {
    const h = harness([{ url: `${API}/user`, body: json('rd-user.json') }])
    expect(await h.service.checkKey('realdebrid', ' KEY999 ')).toEqual({ ok: true, username: 'marie', premiumUntil: '2099-03-03' })
    expect(h.script.requests[0]!.headers!.authorization).toBe('Bearer KEY999')
    expect(h.settings.secret('debridKey')).toBe('KEY999')
    const { debrid } = h.settings.get()
    expect(debrid.service).toBe('realdebrid')
    expect(debrid.account).toMatchObject({ username: 'marie', premiumUntil: '2099-03-03' })
    h.script.assertDone()
  })

  it('says badKey for a refused key and stores nothing', async () => {
    const h = harness([{ url: `${API}/user`, status: 401, body: json('rd-error-bad-token.json') }])
    h.settings.setSecret('debridKey', null)
    expect(await h.service.checkKey('realdebrid', 'nope')).toEqual({ ok: false, reason: 'badKey' })
    expect(h.settings.secret('debridKey')).toBeNull()
    expect(h.settings.get().debrid.account).toBeNull()
  })

  it('says expired for a free account and stores nothing', async () => {
    const h = harness([{ url: `${API}/user`, body: json('rd-user-free.json') }])
    h.settings.setSecret('debridKey', null)
    expect(await h.service.checkKey('realdebrid', 'KEY')).toEqual({ ok: false, reason: 'expired' })
    expect(h.settings.secret('debridKey')).toBeNull()
  })

  it('says network when the service cannot be reached', async () => {
    const h = harness([{ url: `${API}/user`, fail: new Error('offline') }])
    expect(await h.service.checkKey('realdebrid', 'KEY')).toEqual({ ok: false, reason: 'network' })
  })
})

describe('Real-Debrid download', () => {
  it('runs add → choose files → fetch on the service → unrestrict → download, and tells the bar both halves', async () => {
    const h = harness([add, info('rd-info-choose.json'), select, info('rd-info-downloading.json'), info('rd-info-downloaded.json'), unrestrict])
    const rec = recorder()
    const job = debridJob(h.dir, { items: [{ itemId: 7, kind: 'episode', fileIndex: 1 }] })
    const files = await h.service.fetch(job, rec.report, new AbortController().signal)

    expect(files).toEqual([{ itemId: 7, path: join(h.dir, RELATIVE) }])
    expect(Buffer.compare(readFileSync(files[0]!.path), E02)).toBe(0)
    h.script.assertDone()

    const [addReq, , selectReq, , , unrestrictReq] = h.script.requests
    expect(addReq!.body).toBe(new URLSearchParams({ magnet: job.release.source === 'torrent' ? job.release.magnet! : '' }).toString())
    expect(addReq!.headers!['content-type']).toBe('application/x-www-form-urlencoded')
    expect(selectReq!.body).toBe('files=2')
    expect(unrestrictReq!.body).toBe(new URLSearchParams({ link: 'https://real-debrid.com/d/ABCDEFGH2' }).toString())

    const remote = rec.reports.filter((r) => r.stage === 'toService')
    expect(remote).toHaveLength(1)
    expect(remote[0]!.progress).toBeCloseTo(0.2) // 40 % of the service's half
    const local = rec.reports.filter((r) => r.stage === 'downloading' || (r.stage === 'resolving' && r.progress >= 0.5))
    expect(local[0]!.progress).toBe(0.5)
    expect(local.at(-1)!.progress).toBe(1)
    for (let i = 1; i < rec.reports.length; i++) expect(rec.reports[i]!.progress).toBeGreaterThanOrEqual(rec.reports[i - 1]!.progress)
    expect(rec.last!.methodState).toMatchObject({ service: 'realdebrid', remoteId: ID, cached: false })

    const row = h.db.prepare('SELECT download_id, infohash, finished_at, removed_at FROM debrid_torrents WHERE remote_id = ?').get(ID) as Record<string, unknown>
    expect(row).toMatchObject({ download_id: 1, infohash: 'c0ffee00c0ffee00c0ffee00c0ffee00c0ffee00', removed_at: null })
    expect(row.finished_at).toBeTypeOf('string')
  })

  it('shows one 0–100 % download when the service already had the files', async () => {
    const h = harness([add, info('rd-info-choose.json'), select, info('rd-info-downloaded.json'), unrestrict])
    const rec = recorder()
    await h.service.fetch(debridJob(h.dir, { items: [{ itemId: 1, kind: 'episode', fileIndex: 1 }] }), rec.report, new AbortController().signal)
    expect(rec.reports.some((r) => r.stage === 'toService')).toBe(false)
    expect(rec.reports.find((r) => r.stage === 'resolving')!.progress).toBe(0)
    expect(rec.last!.progress).toBe(1)
    expect(rec.last!.methodState).toMatchObject({ cached: true })
  })

  it('picks the biggest real media file when no index is known', async () => {
    const h = harness([add, info('rd-info-choose.json'), select, info('rd-info-downloaded.json'), unrestrict])
    await h.service.fetch(debridJob(h.dir), recorder().report, new AbortController().signal)
    expect(h.script.requests[2]!.body).toBe('files=2')
  })

  it('selects every wanted file and downloads each one in turn', async () => {
    const dl1 = 'https://42.download.real-debrid.com/d/AAA/E01.mkv'
    const e01 = bytes(1000, 1)
    const downloaded = JSON.parse(json('rd-info-downloaded.json'))
    downloaded.files[0].selected = 1
    downloaded.links = ['https://real-debrid.com/d/ABCDEFGH1', 'https://real-debrid.com/d/ABCDEFGH2']
    const h = harness(
      [
        add,
        info('rd-info-choose.json'),
        select,
        { url: `${API}/torrents/info/${ID}`, body: downloaded },
        { ...unrestrict, body: { ...JSON.parse(json('rd-unrestrict.json')), download: dl1, filesize: 1000 } },
        unrestrict
      ],
      { [dl1]: e01, [DL]: E02 }
    )
    const rec = recorder()
    const files = await h.service.fetch(
      debridJob(h.dir, { items: [{ itemId: 1, kind: 'episode', fileIndex: 0 }, { itemId: 2, kind: 'episode', fileIndex: 1 }] }),
      rec.report,
      new AbortController().signal
    )
    expect(h.script.requests[2]!.body).toBe('files=1%2C2')
    expect(files.map((f) => f.itemId)).toEqual([1, 2])
    expect(Buffer.compare(readFileSync(files[0]!.path), e01)).toBe(0)
    expect(Buffer.compare(readFileSync(files[1]!.path), E02)).toBe(0)
    const mid = rec.reports.find((r) => r.stage === 'downloading' && r.progress > 0.4 && r.progress < 0.5)
    expect(mid).toBeDefined() // after the first of two files: 1000 of 2200 bytes
  })

  it('picks one episode out of a pack by its name and asks the service for that file only', async () => {
    const h = harness([add, info('rd-info-choose.json'), select, info('rd-info-downloaded.json'), unrestrict])
    const episode = { itemId: 4, kind: 'episode' as const, title: 'Episode 2', season: 3, episode: 2, fileIndex: null }
    const files = await h.service.fetch(debridJob(h.dir, { media: 'tv', items: [episode] }), recorder().report, new AbortController().signal)
    expect(h.script.requests[2]!.body).toBe('files=2') // not the sample, not the nfo
    expect(files).toEqual([{ itemId: 4, path: join(h.dir, RELATIVE) }])
    h.script.assertDone()
  })

  it('picks the first episode, not the biggest file, when that is the one asked for', async () => {
    const dl1 = 'https://42.download.real-debrid.com/d/AAA/E01.mkv'
    const downloaded = JSON.parse(json('rd-info-downloaded.json'))
    downloaded.files[0].selected = 1
    downloaded.files[1].selected = 0
    downloaded.links = ['https://real-debrid.com/d/ABCDEFGH1']
    const h = harness(
      [add, info('rd-info-choose.json'), select, { url: `${API}/torrents/info/${ID}`, body: downloaded }, { ...unrestrict, body: { ...JSON.parse(json('rd-unrestrict.json')), download: dl1, filesize: 1000 } }],
      { [dl1]: bytes(1000, 1) }
    )
    const episode = { itemId: 4, kind: 'episode' as const, title: 'Episode 1', season: 3, episode: 1, fileIndex: null }
    const files = await h.service.fetch(debridJob(h.dir, { media: 'tv', items: [episode] }), recorder().report, new AbortController().signal)
    expect(h.script.requests[2]!.body).toBe('files=1')
    expect(files[0]!.path).toBe(join(h.dir, 'The.Bear.S03.1080p/The.Bear.S03E01.1080p.mkv'))
  })

  it('adds a .torrent file when the release has no magnet', async () => {
    const torrent = bytes(300, 2)
    const h = harness([
      { url: 'https://tracker.example.invalid/dl/1.torrent', body: torrent },
      { url: `${API}/torrents/addTorrent`, method: 'PUT', status: 201, body: json('rd-add-magnet.json') },
      info('rd-info-choose.json'),
      select,
      info('rd-info-downloaded.json'),
      unrestrict
    ])
    const base = debridJob(h.dir).release
    if (base.source !== 'torrent') throw new Error('fixture')
    await h.service.fetch(
      debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }], release: { ...base, magnet: null, torrentUrl: 'https://tracker.example.invalid/dl/1.torrent' } }),
      recorder().report,
      new AbortController().signal
    )
    expect(h.script.requests[1]!.body).toEqual(torrent)
    expect(h.script.requests[1]!.headers!['content-type']).toBe('application/x-bittorrent')
  })

  it('resumes from methodState without adding the torrent again, and skips files already complete', async () => {
    const h = harness([info('rd-info-downloaded.json')])
    const dest = join(h.dir, RELATIVE)
    await mkdir(join(dest, '..'), { recursive: true })
    await writeFile(dest, E02)
    const files = await h.service.fetch(
      debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }], methodState: { v: 1, service: 'realdebrid', remoteId: ID, cached: false } }),
      recorder().report,
      new AbortController().signal
    )
    expect(files[0]!.path).toBe(dest)
    h.script.assertDone()
    expect(h.cdn.requests).toHaveLength(0)
  })

  it('resumes a half-downloaded file with Range requests instead of starting over', async () => {
    const h = harness([info('rd-info-downloaded.json'), unrestrict])
    const dest = join(h.dir, RELATIVE)
    const partial = Buffer.alloc(E02.length)
    partial.set(E02.subarray(0, 512))
    await mkdir(join(dest, '..'), { recursive: true })
    await writeFile(`${dest}.part`, partial)
    h.db.prepare("INSERT INTO http_parts (download_id, url, file_path, total_bytes, done_ranges, updated_at) VALUES (1, ?, ?, ?, '[[0,512]]', 'now')").run(DL, dest, E02.length)

    const files = await h.service.fetch(
      debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }], methodState: { v: 1, service: 'realdebrid', remoteId: ID, cached: true } }),
      recorder().report,
      new AbortController().signal
    )
    expect(Buffer.compare(readFileSync(files[0]!.path), E02)).toBe(0)
    const asked = h.cdn.requests.filter((r) => r.from !== undefined && r.to !== undefined && r.to > 0)
    expect(asked.length).toBeGreaterThan(0)
    expect(Math.min(...asked.map((r) => r.from!))).toBe(512)
    expect(existsSync(`${dest}.part`)).toBe(false)
  })

  it('adds the torrent again, once, when it vanished from the account while the app was closed', async () => {
    const h = harness([
      { url: `${API}/torrents/info/${ID}`, status: 404, body: { error: 'unknown_ressource', error_code: 7 } },
      add,
      info('rd-info-choose.json'),
      select,
      info('rd-info-downloaded.json'),
      unrestrict
    ])
    const files = await h.service.fetch(
      debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }], methodState: { v: 1, service: 'realdebrid', remoteId: ID, cached: false } }),
      recorder().report,
      new AbortController().signal
    )
    expect(files).toHaveLength(1)
    h.script.assertDone()
  })

  it('waits when the account has too many active torrents, then adds', async () => {
    const h = harness([
      { url: `${API}/torrents/addMagnet`, method: 'POST', status: 400, body: { error: 'too_many_active_downloads', error_code: 21 } },
      add,
      info('rd-info-choose.json'),
      select,
      info('rd-info-downloaded.json'),
      unrestrict
    ])
    await h.service.fetch(debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }] }), recorder().report, new AbortController().signal)
    h.script.assertDone()
  })

  describe('failures', () => {
    const run = (h: ReturnType<typeof harness>) => h.service.fetch(debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }] }), recorder().report, new AbortController().signal)

    it('subscriptionEnded when the account is not premium any more', async () => {
      const h = harness([{ url: `${API}/torrents/addMagnet`, method: 'POST', status: 403, body: json('rd-error-permission.json') }])
      expect((await failureOf(run(h))).code).toBe('subscriptionEnded')
    })

    it('serviceRefused when the key is refused mid-way', async () => {
      const h = harness([add, { url: `${API}/torrents/info/${ID}`, status: 401, body: json('rd-error-bad-token.json') }])
      expect((await failureOf(run(h))).code).toBe('serviceRefused')
    })

    it('noSource when the service calls the torrent dead', async () => {
      const h = harness([add, info('rd-info-dead.json')])
      expect((await failureOf(run(h))).code).toBe('noSource')
    })

    it('noSource when nothing starts for ten minutes', async () => {
      const waiting = Array.from({ length: 130 }, () => info('rd-info-conversion.json'))
      const h = harness([add, ...waiting])
      expect((await failureOf(run(h))).code).toBe('noSource')
    })

    it('network when the service cannot be reached', async () => {
      const h = harness([{ url: `${API}/torrents/addMagnet`, method: 'POST', fail: new Error('offline') }])
      expect((await failureOf(run(h))).code).toBe('network')
    })

    it('serviceRefused when no key is stored', async () => {
      const h = harness([])
      h.settings.setSecret('debridKey', null)
      expect((await failureOf(run(h))).code).toBe('serviceRefused')
    })

    it('noSource when the torrent file cannot be fetched', async () => {
      const h = harness([{ url: 'https://tracker.example.invalid/x.torrent', status: 404 }])
      const base = debridJob(h.dir).release
      if (base.source !== 'torrent') throw new Error('fixture')
      const job = debridJob(h.dir, { release: { ...base, magnet: null, infohash: null, torrentUrl: 'https://tracker.example.invalid/x.torrent' } })
      expect((await failureOf(h.service.fetch(job, recorder().report, new AbortController().signal))).code).toBe('noSource')
    })

    it('noSource when a wanted file index is not in the torrent', async () => {
      const h = harness([add, info('rd-info-choose.json')])
      const job = debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 42 }] })
      expect((await failureOf(h.service.fetch(job, recorder().report, new AbortController().signal))).code).toBe('noSource')
    })

    it('serviceRefused when the download link is refused', async () => {
      const refusing = fakeCdn({ [DL]: E02 }, { statusAt: () => 403 })
      const h = harness([add, info('rd-info-choose.json'), select, info('rd-info-downloaded.json'), unrestrict], undefined, { fetch: refusing.fetch })
      const job = debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }] })
      expect((await failureOf(h.service.fetch(job, recorder().report, new AbortController().signal))).code).toBe('serviceRefused')
    })
  })

  it('stops on abort with an AbortError, keeps the torrent on the account and does not mark it finished', async () => {
    const controller = new AbortController()
    let sleeps = 0
    const h = harness([add, info('rd-info-choose.json'), select, info('rd-info-downloading.json')], undefined, {
      sleep: async () => {
        if (++sleeps === 2) controller.abort()
      }
    })
    const job = debridJob(h.dir, { items: [{ itemId: 1, kind: 'movie', fileIndex: 1 }] })
    const error = await h.service.fetch(job, recorder().report, controller.signal).catch((e: unknown) => e)
    expect((error as Error).name).toBe('AbortError')
    h.script.assertDone()
    const row = h.db.prepare('SELECT finished_at, removed_at FROM debrid_torrents WHERE remote_id = ?').get(ID) as Record<string, unknown>
    expect(row).toEqual({ finished_at: null, removed_at: null })
  })
})

describe('Real-Debrid discard and cleanup', () => {
  it('discard removes the remote torrent, the partial files and the saved ranges', async () => {
    const h = harness([{ url: `${API}/torrents/delete/${ID}`, method: 'DELETE', status: 204 }])
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, download_id, added_at) VALUES ('realdebrid', ?, 1, '2026-10-20T00:00:00Z')").run(ID)
    const part = join(h.dir, 'x', 'a.mkv')
    await mkdir(join(part, '..'), { recursive: true })
    await writeFile(`${part}.part`, 'partial')
    h.db.prepare("INSERT INTO http_parts (download_id, url, file_path, total_bytes, done_ranges, updated_at) VALUES (1, 'u', ?, 10, '[[0,5]]', 'now')").run(part)
    await h.service.discard(debridJob(h.dir, { methodState: { v: 1, service: 'realdebrid', remoteId: ID, cached: false } }))
    expect(existsSync(h.dir)).toBe(false)
    expect(h.db.prepare('SELECT COUNT(*) AS n FROM http_parts').get()).toEqual({ n: 0 })
    expect((h.db.prepare('SELECT removed_at FROM debrid_torrents').get() as { removed_at: string | null }).removed_at).toBeTypeOf('string')
    h.script.assertDone()
  })

  it('discard still cleans locally when the service cannot be reached; the cleanup retries later', async () => {
    const h = harness([{ url: `${API}/torrents/delete/${ID}`, method: 'DELETE', fail: new Error('offline') }])
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, download_id, added_at) VALUES ('realdebrid', ?, 1, '2026-10-20T00:00:00Z')").run(ID)
    await h.service.discard(debridJob(h.dir, { methodState: { v: 1, service: 'realdebrid', remoteId: ID, cached: false } }))
    expect(existsSync(h.dir)).toBe(false)
    expect((h.db.prepare('SELECT removed_at FROM debrid_torrents').get() as { removed_at: string | null }).removed_at).toBeNull()
  })

  it('discard does nothing remote for a job that never reached the service', async () => {
    const h = harness([])
    await h.service.discard(debridJob(h.dir))
    h.script.assertDone()
  })

  it('cleanup removes torrents older than a month and keeps newer ones; a torrent already gone is fine', async () => {
    const h = harness([
      { url: `${API}/torrents/delete/OLD1`, method: 'DELETE', status: 404, body: { error: 'unknown_ressource', error_code: 7 } },
      { url: `${API}/torrents/delete/OLD2`, method: 'DELETE', status: 204 }
    ])
    const insert = h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, added_at) VALUES ('realdebrid', ?, ?)")
    insert.run('OLD1', '2026-09-01T00:00:00.000Z')
    insert.run('OLD2', '2026-09-15T00:00:00.000Z')
    insert.run('NEW', '2026-10-10T00:00:00.000Z')
    h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, added_at) VALUES ('alldebrid', 'OTHER', '2026-01-01T00:00:00.000Z')").run()
    await h.service.cleanup()
    const rows = h.db.prepare('SELECT remote_id, removed_at FROM debrid_torrents ORDER BY remote_id').all() as { remote_id: string; removed_at: string | null }[]
    expect(rows.map((r) => [r.remote_id, r.removed_at !== null])).toEqual([['NEW', false], ['OLD1', true], ['OLD2', true], ['OTHER', false]])
    h.script.assertDone()
  })

  it('cleanup keeps going past a refusal on one torrent but stops when the service is unreachable', async () => {
    const h = harness([
      { url: `${API}/torrents/delete/A`, method: 'DELETE', status: 403, body: { error: 'permission_denied', error_code: 9 } },
      { url: `${API}/torrents/delete/B`, method: 'DELETE', fail: new Error('offline') }
    ])
    const insert = h.db.prepare("INSERT INTO debrid_torrents (service, remote_id, added_at) VALUES ('realdebrid', ?, ?)")
    insert.run('A', '2026-08-01T00:00:00.000Z')
    insert.run('B', '2026-08-02T00:00:00.000Z')
    insert.run('C', '2026-08-03T00:00:00.000Z')
    await h.service.cleanup()
    expect((h.db.prepare('SELECT COUNT(*) AS n FROM debrid_torrents WHERE removed_at IS NULL').get() as { n: number }).n).toBe(3)
    h.script.assertDone()
  })
})

describe('looking at the head of the first video before downloading it', () => {
  const ready = [add, info('rd-info-choose.json'), select, info('rd-info-downloaded.json'), unrestrict]
  const episode = { items: [{ itemId: 7, kind: 'episode' as const, fileIndex: 1 }] }
  const ranges = (h: { cdn: { requests: { range: string | null }[] } }) => h.cdn.requests.map((r) => r.range)

  it('hands over a file holding exactly the head, then downloads the whole file and removes the head', async () => {
    const h = harness(ready, undefined, { peekBytes: 300 })
    const rec = recorder()
    const checkHead = vi.fn(async (path: string) => {
      expect(Buffer.compare(readFileSync(path), E02.subarray(0, 300))).toBe(0)
      expect(ranges(h)).toEqual(['bytes=0-0', 'bytes=0-299'])
      expect(rec.last!.stage).toBe('checking')
    })
    const files = await h.service.fetch(debridJob(h.dir, { ...episode, checkHead }), rec.report, new AbortController().signal)
    expect(checkHead).toHaveBeenCalledOnce()
    expect(Buffer.compare(readFileSync(files[0]!.path), E02)).toBe(0)
    expect(readdirSync(h.dir)).toEqual(['The.Bear.S03.1080p'])
    for (let i = 1; i < rec.reports.length; i++) expect(rec.reports[i]!.progress).toBeGreaterThanOrEqual(rec.reports[i - 1]!.progress)
  })

  it('rejects with the broken-timestamps failure itself and never starts the full download', async () => {
    const h = harness(ready, undefined, { peekBytes: 300 })
    const broken = new MethodFailure('brokenTimestamps', 'broken video timestamps')
    const job = debridJob(h.dir, { ...episode, checkHead: async () => Promise.reject(broken) })
    await expect(h.service.fetch(job, recorder().report, new AbortController().signal)).rejects.toBe(broken)
    expect(ranges(h)).toEqual(['bytes=0-0', 'bytes=0-299'])
    expect(readdirSync(h.dir)).toEqual([])
  })

  it('lets the copy question through unchanged', async () => {
    const h = harness(ready, undefined, { peekBytes: 300 })
    const question = new CopyQuestion('broken timing')
    const job = debridJob(h.dir, { ...episode, checkHead: async () => Promise.reject(question) })
    await expect(h.service.fetch(job, recorder().report, new AbortController().signal)).rejects.toBe(question)
    expect(ranges(h)).toEqual(['bytes=0-0', 'bytes=0-299'])
    expect(readdirSync(h.dir)).toEqual([])
  })

  it('takes the whole file of a small video as its head', async () => {
    const h = harness(ready)
    const checkHead = vi.fn(async (path: string) => expect(Buffer.compare(readFileSync(path), E02)).toBe(0))
    await h.service.fetch(debridJob(h.dir, { ...episode, checkHead }), recorder().report, new AbortController().signal)
    expect(checkHead).toHaveBeenCalledOnce()
    expect(ranges(h).slice(0, 2)).toEqual(['bytes=0-0', `bytes=0-${E02.length - 1}`])
  })

  it('downloads without a look when the host ignores Range', async () => {
    const cdn = fakeCdn({ [DL]: E02 }, { ignoreRange: true })
    const h = harness(ready, undefined, { fetch: cdn.fetch, peekBytes: 300 })
    const checkHead = vi.fn(async () => {})
    const files = await h.service.fetch(debridJob(h.dir, { ...episode, checkHead }), recorder().report, new AbortController().signal)
    expect(checkHead).not.toHaveBeenCalled()
    expect(Buffer.compare(readFileSync(files[0]!.path), E02)).toBe(0)
    expect(readdirSync(h.dir)).toEqual(['The.Bear.S03.1080p'])
  })

  it('stops the head on abort and leaves no head file behind', async () => {
    const controller = new AbortController()
    const cdn = fakeCdn({ [DL]: E02 }, { onRequest: (r) => void (r.range === 'bytes=0-299' && controller.abort()) })
    const h = harness(ready, undefined, { fetch: cdn.fetch, peekBytes: 300 })
    const checkHead = vi.fn(async () => {})
    const error = await h.service.fetch(debridJob(h.dir, { ...episode, checkHead }), recorder().report, controller.signal).catch((e: unknown) => e)
    expect((error as Error).name).toBe('AbortError')
    expect(checkHead).not.toHaveBeenCalled()
    expect(existsSync(join(h.dir, 'The.Bear.S03.1080p'))).toBe(false)
    expect(readdirSync(h.dir)).toEqual([])
  })
})
