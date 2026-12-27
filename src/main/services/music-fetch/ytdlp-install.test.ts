import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeRunner } from '@test/helpers/music-fetch'
import { createTestDb } from '@test/helpers/db'
import { replay, type ReplayStep } from '@test/helpers/http'
import { createPoliteClient } from '../../http/polite'
import { CHECK_EVERY_MS, MIN_GAP_MS, assetName, createYtDlpInstall, isNewerVersion } from './ytdlp-install'

describe('which build for which computer', () => {
  it.each([
    ['linux', 'x64', 'yt-dlp_linux'],
    ['linux', 'arm64', 'yt-dlp_linux_aarch64'],
    ['darwin', 'arm64', 'yt-dlp_macos'],
    ['darwin', 'x64', 'yt-dlp_macos'],
    ['win32', 'x64', 'yt-dlp.exe'],
    ['win32', 'arm64', 'yt-dlp_arm64.exe'],
    ['win32', 'ia32', 'yt-dlp_x86.exe']
  ] as const)('%s %s → %s', (platform, arch, name) => {
    expect(assetName(platform, arch)).toBe(name)
  })

  it('refuses a computer yt-dlp has no build for', () => {
    expect(() => assetName('linux', 'riscv64')).toThrow(/No yt-dlp build/)
    expect(() => assetName('freebsd', 'x64')).toThrow()
  })
})

it('compares dated versions by number, not by text', () => {
  expect(isNewerVersion('2026.09.01', '2026.08.19')).toBe(true)
  expect(isNewerVersion('2026.08.19', '2026.08.19')).toBe(false)
  expect(isNewerVersion('2026.08.19', '2026.09.01')).toBe(false)
  expect(isNewerVersion('2026.10.02', '2026.9.30')).toBe(true)
  expect(isNewerVersion('2026.08.19.232512', '2026.08.19')).toBe(true)
  expect(isNewerVersion('2026.08.19', '2026.08.19.232512')).toBe(false)
})

describe('the copy in use', () => {
  let root: string
  let dir: string
  let bundledDir: string
  beforeEach(async () => {
    root = await mkdtemp(join(tmpdir(), 'babidiboo-ytdlp-'))
    dir = join(root, 'data')
    bundledDir = join(root, 'bin')
    await mkdir(bundledDir)
  })
  afterEach(() => rm(root, { recursive: true, force: true }))

  const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases'
  const program = (version: string): Uint8Array => new TextEncoder().encode(`#!/bin/sh\necho ${version}\n`)
  const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
  const latest = (version: string): ReplayStep => ({ url: `${RELEASES}/latest`, status: 302, headers: { location: `${RELEASES}/tag/${version}` } })
  const sums = (version: string, entries: [string, string][]): ReplayStep => ({
    url: `${RELEASES}/download/${version}/SHA2-256SUMS`,
    body: entries.map(([hash, file]) => `${hash}  ${file}`).join('\n') + '\n'
  })
  const asset = (version: string, bytes: Uint8Array): ReplayStep => ({ url: `${RELEASES}/download/${version}/yt-dlp_linux`, body: bytes })
  /** Every request of a check that finds and downloads `version`. */
  const update = (version: string, bytes = program(version)): ReplayStep[] => [
    latest(version),
    sums(version, [['0'.repeat(64), 'yt-dlp'], [sha(bytes), 'yt-dlp_linux']]),
    asset(version, bytes)
  ]
  const offline: ReplayStep = { url: `${RELEASES}/latest`, fail: new Error('offline') }

  const bundle = (version: string): Promise<void> => writeFile(join(bundledDir, `yt-dlp-${version}-linux-x64`), program(version))
  const downloaded = async (version: string): Promise<void> => {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, `yt-dlp-${version}`), program(version))
  }

  /** One launch of the app. `db` carries over to the next one. */
  function launch(steps: ReplayStep[], { db = createTestDb(), clock = { now: 1_800_000_000_000 } } = {}) {
    const script = replay(steps)
    const http = createPoliteClient({ transport: script.transport, sleep: async () => {}, maxRetries: 0, networkRetries: 0 })
    // The new program "runs" and says the version written in it.
    const runner = fakeRunner(async (call) => ({ stdout: [/echo (\S+)/.exec(await readFile(call.command, 'utf8'))?.[1] ?? ''] }))
    const timers: { fn: () => void; ms: number }[] = []
    const later = (fn: () => void, ms: number): void => void timers.push({ fn, ms })
    const install = createYtDlpInstall({ db, http, dir, bundledDir, run: runner.run, platform: 'linux', arch: 'x64', now: () => clock.now, later })
    return {
      db,
      clock,
      script,
      install,
      inUse: async () => basename(await install.binary()),
      /** Waits for the check under way to end and says how long until the next one. */
      nextIn: () => vi.waitFor(() => (expect(timers).toHaveLength(1), timers[0]!.ms)),
      /** Lets that time pass. */
      elapse: () => {
        const timer = timers.shift()!
        clock.now += timer.ms
        timer.fn()
      }
    }
  }

  beforeEach(() => void vi.spyOn(console, 'error').mockImplementation(() => {}))
  afterEach(() => vi.restoreAllMocks())

  it('first use works from the package alone, without asking GitHub', async () => {
    await bundle('2026.08.19')
    const app = launch([])
    expect(await app.install.binary()).toBe(join(bundledDir, 'yt-dlp-2026.08.19-linux-x64'))
    expect(app.script.requests).toEqual([])
  })

  it.each([
    ['the download is newer than the package', '2026.08.19', '2026.09.02', 'yt-dlp-2026.09.02'],
    ['an app update brought a newer one', '2026.10.01', '2026.09.02', 'yt-dlp-2026.10.01-linux-x64'],
    ['both are the same', '2026.09.02', '2026.09.02', 'yt-dlp-2026.09.02-linux-x64']
  ])('the newer copy wins: %s', async (_case, shipped, fetched, used) => {
    await bundle(shipped)
    await downloaded(fetched)
    expect(await launch([]).inUse()).toBe(used)
  })

  it('leaves alone the copies made for other systems', async () => {
    await writeFile(join(bundledDir, 'yt-dlp-2026.12.01-darwin-arm64'), 'mac')
    await bundle('2026.08.19')
    expect(await launch([]).inUse()).toBe('yt-dlp-2026.08.19-linux-x64')
  })

  it('at launch, fetches a newer one than the package holds; songs meanwhile use the package', async () => {
    await bundle('2026.08.19')
    const app = launch(update('2026.09.02'))
    app.install.start()
    expect(await app.inUse()).toBe('yt-dlp-2026.08.19-linux-x64')
    expect(await app.nextIn()).toBe(CHECK_EVERY_MS)
    app.script.assertDone()
    expect(await app.inUse()).toBe('yt-dlp-2026.09.02')
    expect(await readFile(await app.install.binary())).toEqual(Buffer.from(program('2026.09.02')))
  })

  it('looks again every hour, and downloads nothing when nothing is newer', async () => {
    await bundle('2026.08.19')
    const app = launch([latest('2026.08.19'), latest('2026.08.19'), ...update('2026.09.02')])
    app.install.start()
    expect(await app.nextIn()).toBe(CHECK_EVERY_MS)
    app.elapse()
    expect(await app.nextIn()).toBe(CHECK_EVERY_MS)
    expect(await app.inUse()).toBe('yt-dlp-2026.08.19-linux-x64')
    app.elapse()
    await app.nextIn()
    app.script.assertDone()
    expect(await app.inUse()).toBe('yt-dlp-2026.09.02')
  })

  it('a song that started with the old copy keeps it; the next launch removes it', async () => {
    await bundle('2026.08.01')
    await downloaded('2026.08.19')
    const app = launch(update('2026.09.02'))
    const inUseBySong = await app.install.binary()
    app.install.start()
    await app.nextIn()
    expect(await app.inUse()).toBe('yt-dlp-2026.09.02')
    expect((await stat(inUseBySong)).isFile()).toBe(true)

    const next = launch([latest('2026.09.02')])
    next.install.start()
    await next.nextIn()
    expect(await readdir(dir)).toEqual(['yt-dlp-2026.09.02'])
  })

  it('removes what the versions before this one left behind, half-written files included', async () => {
    await bundle('2026.08.19')
    await mkdir(dir)
    for (const name of ['yt-dlp', 'yt-dlp.new', 'new']) await writeFile(join(dir, name), 'old')
    const app = launch([latest('2026.08.19')])
    app.install.start()
    await app.nextIn()
    expect(await readdir(dir)).toEqual([])
  })

  it('started again and again, asks GitHub at most every ten minutes', async () => {
    await bundle('2026.08.19')
    const first = launch([latest('2026.08.19')])
    first.install.start()
    await first.nextIn()
    first.clock.now += 60_000
    const second = launch([latest('2026.08.19')], first)
    second.install.start()
    expect(await second.nextIn()).toBe(MIN_GAP_MS - 60_000)
    expect(second.script.requests).toEqual([])
    second.elapse()
    await second.nextIn()
    second.script.assertDone()
  })

  it('when GitHub cannot be reached: keeps the copy it has and waits longer after each failure, an hour at most', async () => {
    await bundle('2026.08.19')
    const app = launch([offline, { url: `${RELEASES}/latest`, status: 503 }, offline, offline, latest('2026.08.19')])
    app.install.start()
    const waits: number[] = []
    for (let i = 0; i < 4; i++) {
      waits.push(await app.nextIn())
      app.elapse()
    }
    expect(waits).toEqual([MIN_GAP_MS, 2 * MIN_GAP_MS, 4 * MIN_GAP_MS, CHECK_EVERY_MS])
    expect(await app.nextIn()).toBe(CHECK_EVERY_MS)
    app.script.assertDone()
    expect(await app.inUse()).toBe('yt-dlp-2026.08.19-linux-x64')
  })

  it.each([
    ['its checksum does not match', [latest('2026.09.02'), sums('2026.09.02', [[sha(program('other')), 'yt-dlp_linux']]), asset('2026.09.02', program('2026.09.02'))]],
    ['no checksum is published for it', [latest('2026.09.02'), sums('2026.09.02', [['0'.repeat(64), 'yt-dlp']])]],
    ['it says another version', update('2026.09.02', program('2026.09.01'))]
  ])('never uses a download when %s', async (_case, steps) => {
    await bundle('2026.08.19')
    const app = launch(steps)
    app.install.start()
    await app.nextIn()
    app.script.assertDone()
    expect(await app.inUse()).toBe('yt-dlp-2026.08.19-linux-x64')
    expect(await readdir(dir).catch(() => [])).toEqual([])
  })

  it('does not download a build that does not run here again every hour, only the one after it', async () => {
    await bundle('2026.08.19')
    const app = launch([...update('2026.09.02', program('broken')), latest('2026.09.02'), ...update('2026.09.05')])
    app.install.start()
    for (let i = 0; i < 2; i++) {
      await app.nextIn()
      app.elapse()
    }
    await app.nextIn()
    app.script.assertDone()
    expect(await app.inUse()).toBe('yt-dlp-2026.09.05')
  })

  describe('without a copy in the package (development)', () => {
    it('a song waits for the download', async () => {
      const app = launch(update('2026.08.19'))
      expect(await Promise.all([app.inUse(), app.inUse()])).toEqual(['yt-dlp-2026.08.19', 'yt-dlp-2026.08.19'])
      app.script.assertDone()
    })

    // Windows has no execute bit: any file there is runnable by name, so there is nothing to set.
    it.skipIf(process.platform === 'win32')('the download is made runnable', async () => {
      const app = launch(update('2026.08.19'))
      expect((await stat(await app.install.binary())).mode & 0o111).not.toBe(0)
    })

    it('a song fails when GitHub cannot be reached, and the next one asks again', async () => {
      const app = launch([offline, ...update('2026.08.19')])
      await expect(app.install.binary()).rejects.toMatchObject({ code: 'NETWORK' })
      expect(await app.inUse()).toBe('yt-dlp-2026.08.19')
    })
  })
})
