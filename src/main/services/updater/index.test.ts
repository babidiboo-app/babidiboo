import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Note, UpdatePrompt, UpdateStatus } from '@shared/types'
import { createEventBus } from '../../app/events'
import { createPoliteClient } from '../../http/polite'
import { replay, type Replay, type ReplayStep } from '@test/helpers/http'
import { BUILDS_GITHUB_URL } from '@shared/builds'
import { createBuildsSource } from '../builds/source'
import type { Tor } from '../builds/tor'
import { REMIND_AFTER_MS, type IgnoreStore } from './choices'
import { CHECK_EVERY_MS, createUpdater, DOWNLOADS_OVER_MS, type UpdaterService } from './index'
import type { NativeUpdater, UpdaterHost } from './host'
import type { SwapCommand } from './mac'
import type { OwnInstallFacts } from './plan'

const WEB = BUILDS_GITHUB_URL
const ONION = 'http://example.onion'
const SOCKS = '127.0.0.1:9150'

const yml = (version: string, files: string[]) => [`version: ${version}`, 'files:', ...files.flatMap((url) => [`  - url: ${url}`, '    sha512: x'])].join('\n')
/** latest.yml of the Windows installer at `base`. */
const winFeed = (version: string, base = WEB): ReplayStep => ({ url: `${base}/latest.yml`, body: yml(version, [`babidiboo-${version}-setup.exe`]) })
/** latest-linux.yml: every Linux package in one feed, as electron-builder writes it. */
const linuxFeed = (version: string, base = WEB): ReplayStep => ({
  url: `${base}/latest-linux.yml`,
  body: yml(version, [`babidiboo-${version}-x86_64.AppImage`, `babidiboo-${version}-amd64.deb`, `babidiboo-${version}-x86_64.rpm`, `babidiboo-${version}-x64.pacman`])
})

let root: string
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'babidiboo-upd-'))
})
afterEach(() => rm(root, { recursive: true, force: true }))

interface FakeNative extends NativeUpdater {
  checks: { url: string; socks: string | null }[]
  installs: number
  offer: { version: string } | null
  failDownload?: Error
  failInstall?: Error
  progress: number[]
}

function fakeNative(offer: { version: string } | null): FakeNative {
  const native: FakeNative = {
    checks: [],
    installs: 0,
    offer,
    progress: [],
    async check(url, socks) {
      native.checks.push({ url, socks })
      return native.offer
    },
    async download(onProgress) {
      for (const f of native.progress) onProgress(f)
      if (native.failDownload) throw native.failDownload
      return '/cache/pending/update.pkg'
    },
    quitAndInstall() {
      if (native.failInstall) throw native.failInstall
      native.installs++
    }
  }
  return native
}

interface FakeTor extends Tor {
  acquired: number
  released: number
}

/** A Tor that starts (or fails to start with `fail`). */
function fakeTor(fail?: Error): FakeTor {
  const tor: FakeTor = {
    acquired: 0,
    released: 0,
    async acquire() {
      if (fail) throw fail
      tor.acquired++
      return { socks: SOCKS, release: () => void tor.released++ }
    }
  }
  return tor
}

interface TorRoute {
  tor: FakeTor
  /** Requests answered over Tor, in order. */
  steps: ReplayStep[]
  /** Why the web address is refused (dev run, BABIDIBOO_NO_WEB_DOOR); open when unset. */
  webRefused?: string
}

interface Setup {
  updater: UpdaterService
  statuses: UpdateStatus[]
  /** What the message bar was told. */
  notes: Note[]
  /** Update windows opened. */
  prompts: UpdatePrompt[]
  /** The stored "Ignore this update" version. */
  ignored: { version: string | null }
  /** The updater's clock; tests move it. */
  clock: { now: number }
  /** Whether something is downloading; `changed` tells the updater that a row changed. */
  downloads: { running: boolean; changed(): void }
  host: UpdaterHost
  native: FakeNative
  swaps: SwapCommand[]
  extracted: string[]
  /** Requests to the web address. */
  requests: Replay
  /** Requests over Tor (empty script on the web route). */
  torRequests: Replay
  log: string[]
}

function setup(
  steps: ReplayStep[],
  over: Partial<UpdaterHost> = {},
  offer: { version: string } | null = { version: '0.2.0' },
  torRoute?: TorRoute,
  ignored: { version: string | null } = { version: null }
): Setup {
  const native = fakeNative(offer)
  const swaps: SwapCommand[] = []
  const extracted: string[] = []
  const host: UpdaterHost = {
    version: '0.1.0',
    platform: 'win32',
    arch: 'x64',
    packaged: true,
    appImage: false,
    packageType: null,
    updatesDir: join(root, 'updates'),
    native: () => native,
    async extractZip(_zip, destination) {
      extracted.push(destination)
      await mkdir(join(destination, 'babidiboo.app', 'Contents'), { recursive: true })
    },
    bundlePath: () => '/Applications/babidiboo.app',
    canReplace: async () => true,
    quitAndRun: (command) => void swaps.push(command),
    ownInstall: async () => ({ helper: false, policy: false, pkexec: null }),
    run: async () => 0,
    relaunch: () => {},
    ...over
  }
  const requests = replay(steps)
  const torRequests = replay(torRoute?.steps ?? [])
  const events = createEventBus()
  const statuses: UpdateStatus[] = []
  const notes: Note[] = []
  const prompts: UpdatePrompt[] = []
  events.subscribe((event, payload) => {
    if (event === 'updates.status') statuses.push(payload as UpdateStatus)
    if (event === 'notes.push') notes.push(payload as Note)
    if (event === 'updates.prompt') prompts.push(payload as UpdatePrompt)
  })
  const clock = { now: 1_000_000 }
  const downloads = { running: false, changed: () => events.emit('downloads.removed', { id: 1 }) }
  const store: IgnoreStore = { load: () => ignored.version, save: (version) => void (ignored.version = version) }
  const log: string[] = []
  // Without a Tor script, Tor cannot run here and only the direct web address is left.
  const builds = createBuildsSource({
    http: createPoliteClient({ transport: requests.transport, sleep: async () => {} }),
    tor: torRoute?.tor ?? null,
    webRefused: torRoute?.webRefused ?? null,
    onionUrls: torRoute ? [ONION] : [],
    webUrls: [WEB],
    torHttp: (socks) => {
      expect(socks).toBe(SOCKS)
      return createPoliteClient({ transport: torRequests.transport, sleep: async () => {} })
    },
    log: (line) => void log.push(line)
  })
  const updater = createUpdater({ events, builds, ignored: store, downloadsRunning: () => downloads.running, now: () => clock.now }, host)
  return { updater, statuses, notes, prompts, ignored, clock, downloads, host, native, swaps, extracted, requests, torRequests, log }
}

describe('on Windows and AppImage (silent update on next launch)', () => {
  it('reads latest.yml, hands the folder to electron-updater, downloads, and ends ready without a password', async () => {
    const s = setup([winFeed('0.2.0')])
    s.native.progress = [0.1, 0.1004, 0.5, 1]
    await s.updater.checkNow()

    expect(s.native.checks).toEqual([{ url: WEB, socks: null }])
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: false })
    expect(s.statuses.map((x) => x.state)).toEqual(['checking', 'downloading', 'downloading', 'downloading', 'downloading', 'ready'])
    // Repeated whole percents are not re-announced.
    expect(s.statuses.flatMap((x) => (x.state === 'downloading' ? [x.progress] : []))).toEqual([0, 0.1, 0.5, 1])
    s.requests.assertDone()
  })

  it('asks electron-updater to install on quit for Windows and AppImage', async () => {
    for (const [over, feed] of [
      [{}, winFeed('0.2.0')],
      [{ platform: 'linux' as const, appImage: true }, linuxFeed('0.2.0')]
    ] as const) {
      const seen: boolean[] = []
      const s = setup([feed], { ...over, native: (installOnQuit) => (seen.push(installOnQuit), fakeNative({ version: '0.2.0' })) })
      await s.updater.checkNow()
      expect(seen).toEqual([true])
      expect(s.updater.status()).toMatchObject({ state: 'ready' })
    }
  })

  it('says up to date and downloads nothing when the feed is not newer', async () => {
    const s = setup([winFeed('0.1.0')])
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'upToDate' })
    expect(s.notes).toEqual([])
    expect(s.native.checks).toEqual([])
  })

  it('says up to date when the feed looks newer but electron-updater offers nothing', async () => {
    const s = setup([winFeed('0.3.0')], {}, null)
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'upToDate' })
  })

  it('fails without starting electron-updater when the feed has no installer for this system', async () => {
    const s = setup([{ url: `${WEB}/latest.yml`, body: yml('0.2.0', ['babidiboo-0.2.0-x86_64.AppImage']) }])
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
    expect(s.native.checks).toEqual([])
  })

  it('install() restarts into the update', async () => {
    const s = setup([winFeed('0.2.0')])
    await s.updater.checkNow()
    await s.updater.install()
    expect(s.native.installs).toBe(1)
  })
})

describe('on deb / rpm / Arch packages (password at install)', () => {
  it.each(['deb', 'rpm', 'pacman'])('%s: finds the update without downloading, downloads on download(), is ready with needsPassword, never installs on quit', async (packageType) => {
    const seen: boolean[] = []
    const native = fakeNative({ version: '0.2.0' })
    native.progress = [0.5]
    const s = setup([linuxFeed('0.2.0'), linuxFeed('0.2.0')], {
      platform: 'linux',
      packageType,
      native: (installOnQuit) => (seen.push(installOnQuit), native)
    })
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'available', version: '0.2.0' })
    expect(s.statuses.some((x) => x.state === 'downloading')).toBe(false)

    await s.updater.download()
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: true })
    expect(s.statuses.filter((x) => x.state === 'downloading')).toEqual([
      { state: 'downloading', version: '0.2.0', progress: 0 },
      { state: 'downloading', version: '0.2.0', progress: 0.5 }
    ])
    expect(seen).toEqual([false])
    expect(native.installs).toBe(0)
    s.requests.assertDone()
  })

  it('keeps the update ready when the password prompt is refused, and lets the user try again', async () => {
    const native = fakeNative({ version: '0.2.0' })
    native.failInstall = new Error('Authentication cancelled')
    const s = setup([linuxFeed('0.2.0')], { platform: 'linux', packageType: 'deb', native: () => native })
    await s.updater.download({ fromPrompt: true })

    await expect(s.updater.install()).rejects.toMatchObject({ code: 'INTERNAL', message: 'Authentication cancelled' })
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: true, installFailed: true })
    // The failed try opens no second window; the one on screen shows the failure.
    expect(s.prompts).toHaveLength(1)

    native.failInstall = undefined
    await s.updater.install()
    expect(native.installs).toBe(1)
  })
})

describe('on macOS (own updater)', () => {
  const zip = randomBytes(300)
  const sha512 = createHash('sha512').update(zip).digest('base64')
  const feedYml = (version: string) =>
    [
      `version: ${version}`,
      'files:',
      `  - url: babidiboo-${version}-arm64-mac.zip`,
      `    sha512: ${sha512}`,
      `    size: ${zip.length}`,
      `  - url: babidiboo-${version}-x64-mac.zip`,
      '    sha512: other',
      '    size: 5'
    ].join('\n')
  const mac = (over: Partial<UpdaterHost> = {}) => ({ platform: 'darwin' as const, arch: 'arm64', ...over })
  const feedStep = (version = '0.2.0', base = WEB): ReplayStep => ({ url: `${base}/latest-mac.yml`, body: feedYml(version) })
  const zipStep = (version = '0.2.0', base = WEB): ReplayStep => ({
    url: `${base}/babidiboo-${version}-arm64-mac.zip`,
    status: 206,
    headers: { 'content-range': `bytes 0-${zip.length - 1}/${zip.length}` },
    body: zip
  })

  it('downloads the build for this processor, unzips it, and is ready without a password', async () => {
    const s = setup([feedStep(), zipStep()], mac())
    await s.updater.download()

    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: false })
    expect(s.extracted).toEqual([join(root, 'updates', 'app')])
    expect(existsSync(join(root, 'updates', 'babidiboo-0.2.0-arm64-mac.zip'))).toBe(false)
    s.requests.assertDone()
  })

  it('downloads over Tor when the feed came over Tor', async () => {
    const tor = fakeTor()
    const s = setup([], mac(), undefined, { tor, steps: [feedStep(), zipStep()] })
    await s.updater.download()
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: false })
    s.torRequests.assertDone()
    expect(s.requests.requests).toEqual([])
    expect(tor.released).toBe(1)
  })

  it('install() hands the swap to the host with the running pid, the installed bundle and the new bundle', async () => {
    const s = setup([feedStep(), zipStep()], mac())
    await s.updater.download()
    await s.updater.install()

    expect(s.swaps).toHaveLength(1)
    const [, , , pid, bundle, next, leftovers] = s.swaps[0]!.args
    expect([pid, bundle, next, leftovers]).toEqual([String(process.pid), '/Applications/babidiboo.app', join(root, 'updates', 'app', 'babidiboo.app'), join(root, 'updates')])
  })

  it('clears an old download folder before fetching', async () => {
    await mkdir(join(root, 'updates'), { recursive: true })
    await writeFile(join(root, 'updates', 'stale.zip'), 'old')
    const s = setup([feedStep(), zipStep()], mac())
    await s.updater.download()
    expect(existsSync(join(root, 'updates', 'stale.zip'))).toBe(false)
  })

  it('finds the update without downloading it until download() is asked', async () => {
    const s = setup([feedStep()], mac())
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'available', version: '0.2.0' })
    expect(s.prompts).toEqual([{ kind: 'available', version: '0.2.0', needsPassword: false }])
    s.requests.assertDone()
  })

  it('asks for a manual download (and downloads nothing) when the app cannot replace itself', async () => {
    const s = setup([feedStep()], mac({ canReplace: async () => false }))
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'manual', version: '0.2.0' })
    expect(s.prompts).toEqual([{ kind: 'manual', version: '0.2.0', needsPassword: false }])
    expect(s.notes).toEqual([])
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'NOT_FOUND' })
    s.requests.assertDone()
  })

  it('asks for a manual download when the app is not running from an app bundle', async () => {
    const s = setup([feedStep()], mac({ bundlePath: () => null }))
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'manual', version: '0.2.0' })
  })

  it('fails (and installs nothing) when the download does not match its checksum', async () => {
    const bad: ReplayStep = { ...zipStep(), body: randomBytes(300) }
    const s = setup([feedStep(), bad], mac())
    await s.updater.download()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('fails when the zip holds no app', async () => {
    const s = setup([feedStep(), zipStep()], mac({ extractZip: async (_zip, to) => void (await mkdir(to, { recursive: true })) }))
    await s.updater.download()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
  })

  it('says up to date when the feed is not newer than the running version', async () => {
    const s = setup([feedStep('0.1.0')], mac())
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'upToDate' })
  })
})

describe('the routes: web address through Tor, then the onion, then the web address directly', () => {
  it('goes to the web address directly when Tor cannot run here, and hands electron-updater no proxy', async () => {
    const s = setup([winFeed('0.2.0')])
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'ready' })
    expect(s.native.checks).toEqual([{ url: WEB, socks: null }])
    expect(s.log.at(-1)).toBe(`update check: done over the web address at ${WEB}`)
  })

  it('reaches the web address through Tor first and never connects directly when that works', async () => {
    const tor = fakeTor()
    const s = setup([], {}, undefined, { tor, steps: [winFeed('0.2.0')] })
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: false })
    // electron-updater reads the same folder through the same SOCKS port.
    expect(s.native.checks).toEqual([{ url: WEB, socks: SOCKS }])
    expect(s.requests.requests).toEqual([])
    expect([tor.acquired, tor.released]).toEqual([1, 1])
    expect(s.log).toEqual([`update check: done over Tor at ${WEB}`])
  })

  it('then tries the onion address over Tor', async () => {
    const tor = fakeTor()
    const s = setup([], { platform: 'linux', packageType: 'deb' }, undefined, {
      tor,
      steps: [{ url: `${WEB}/latest-linux.yml`, fail: new Error('exit refused') }, linuxFeed('0.2.0', ONION)]
    })
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'available', version: '0.2.0' })
    expect(s.native.checks).toEqual([{ url: ONION, socks: SOCKS }])
    expect(s.requests.requests).toEqual([])
    expect(tor.released).toBe(1)
  })

  it('runs the whole check again on the web address directly when Tor fails, and releases Tor first', async () => {
    const tor = fakeTor()
    const s = setup([linuxFeed('0.2.0')], { platform: 'linux', packageType: 'deb' }, undefined, {
      tor,
      steps: [
        { url: `${WEB}/latest-linux.yml`, fail: new Error('exit refused') },
        { url: `${ONION}/latest-linux.yml`, fail: new Error('onion unreachable') }
      ]
    })
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'available', version: '0.2.0' })
    expect(s.native.checks).toEqual([{ url: WEB, socks: null }])
    expect(tor.released).toBe(1)
    expect(s.log).toContain('update check: trying the web address directly')
  })

  it('falls back to the web address directly when Tor cannot start in time', async () => {
    const s = setup([winFeed('0.2.0')], {}, undefined, { tor: fakeTor(new Error('Tor did not start within 90 s')), steps: [] })
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'ready' })
    expect(s.native.checks).toEqual([{ url: WEB, socks: null }])
  })

  it('never connects directly when the web address is refused, and fails when Tor finds nothing', async () => {
    const s = setup([], {}, undefined, {
      tor: fakeTor(),
      webRefused: 'BABIDIBOO_NO_WEB_DOOR is set',
      steps: [
        { url: `${WEB}/latest.yml`, status: 503 },
        { url: `${ONION}/latest.yml`, status: 404 }
      ]
    })
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
    expect(s.requests.requests).toEqual([])
  })

  it('fails the check when every route fails', async () => {
    const s = setup([{ url: `${WEB}/latest.yml`, status: 503 }], {}, undefined, {
      tor: fakeTor(),
      steps: [
        { url: `${WEB}/latest.yml`, status: 503 },
        { url: `${ONION}/latest.yml`, status: 404 }
      ]
    })
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
    expect(s.log.at(-1)).toMatch(/^update check: failed over the web address at /)
  })
})

describe('failures and guards', () => {
  it('turns a network failure into a failed status, then recovers on the next check', async () => {
    const s = setup([{ url: `${WEB}/latest.yml`, fail: new Error('offline') }, winFeed('0.2.0')])
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'ready' })
  })

  it('turns a failed download into a failed status with the reason', async () => {
    const native = fakeNative({ version: '0.2.0' })
    native.failDownload = new Error('disk full')
    const s = setup([winFeed('0.2.0')], { native: () => native })
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'failed', message: 'disk full' })
  })

  it('treats a feed that is not one as a failure', async () => {
    const s = setup([{ url: `${WEB}/latest.yml`, body: { name: 'x' } }])
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
  })

  it('says it cannot update itself, and never checks, when running from source or on an unmanaged install', async () => {
    for (const over of [{ packaged: false }, { platform: 'linux' as const }]) {
      const s = setup([], over)
      await s.updater.checkNow({ manual: true })
      s.updater.start()
      expect(s.updater.status()).toEqual({ state: 'unsupported' })
      expect(s.statuses).toEqual([])
      s.requests.assertDone()
    }
  })

  it('shares one check between callers that ask at the same time', async () => {
    const s = setup([winFeed('0.2.0')])
    await Promise.all([s.updater.checkNow(), s.updater.checkNow()])
    expect(s.requests.requests).toHaveLength(1)
  })

  it('an update that waits stays as it is, without a word, while later checks find nothing newer or fail', async () => {
    const s = setup([winFeed('0.2.0'), winFeed('0.2.0'), { url: `${WEB}/latest.yml`, fail: new Error('offline') }])
    await s.updater.checkNow()
    const said = s.statuses.length
    await s.updater.checkNow()
    await s.updater.checkNow()
    s.requests.assertDone()
    expect(s.statuses).toHaveLength(said)
    await s.updater.install()
    expect(s.native.installs).toBe(1)
  })

  it('a newer version takes the place of the one that waits', async () => {
    const s = setup([winFeed('0.2.0'), winFeed('0.3.0')])
    await s.updater.checkNow()
    s.native.offer = { version: '0.3.0' }
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.3.0', needsPassword: false })
    expect(s.notes.map((n) => n.id)).toEqual(['update-ready-0.2.0', 'update-ready-0.3.0'])
  })

  it('an older update that went to make room is not offered when the newer download breaks', async () => {
    const s = setup([winFeed('0.2.0'), winFeed('0.3.0')])
    await s.updater.checkNow()
    s.native.offer = { version: '0.3.0' }
    s.native.failDownload = new Error('disk full')
    await s.updater.checkNow()
    expect(s.updater.status()).toEqual({ state: 'failed', message: 'disk full' })
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })

  it('install() refuses when nothing is ready', async () => {
    const s = setup([])
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})

describe('the message bar', () => {
  it('Windows/AppImage: says once that a background update is ready, with the Restart to update button, and opens no window', async () => {
    const s = setup([linuxFeed('0.2.0')], { platform: 'linux', appImage: true })
    await s.updater.checkNow()
    expect(s.notes).toEqual([{ id: 'update-ready-0.2.0', level: 'info', key: 'common:update.ready', params: { version: '0.2.0' }, action: 'update' }])
    expect(s.prompts).toEqual([])
  })

  it('Windows/AppImage: says it again while it waits, every two hours at most', async () => {
    const s = setup([winFeed('0.2.0'), winFeed('0.2.0'), winFeed('0.2.0')])
    await s.updater.checkNow()
    s.clock.now += REMIND_AFTER_MS - 1
    await s.updater.checkNow()
    expect(s.notes).toHaveLength(1)
    s.clock.now += 1
    await s.updater.checkNow()
    expect(s.notes).toHaveLength(2)
  })

  it('says nothing when the person asked from Settings (Settings shows it)', async () => {
    const s = setup([winFeed('0.2.0')])
    await s.updater.checkNow({ manual: true })
    expect(s.updater.status()).toMatchObject({ state: 'ready', version: '0.2.0' })
    expect(s.notes).toEqual([])
  })

  it('says nothing when the person asks while a background check is already running', async () => {
    const s = setup([winFeed('0.2.0')])
    const background = s.updater.checkNow()
    await s.updater.checkNow({ manual: true })
    await background
    expect(s.requests.requests).toHaveLength(1)
    expect(s.notes).toEqual([])
  })

  it('a later background check speaks again once a manual one is over', async () => {
    const s = setup([{ url: `${WEB}/latest.yml`, fail: new Error('offline') }, winFeed('0.2.0')])
    await s.updater.checkNow({ manual: true })
    expect(s.updater.status()).toMatchObject({ state: 'failed' })
    await s.updater.checkNow()
    expect(s.notes).toHaveLength(1)
  })
})

describe('asking first (deb / rpm / Arch, macOS): the two windows, later and ignore', () => {
  const deb = { platform: 'linux' as const, packageType: 'deb' }
  const available: UpdatePrompt = { kind: 'available', version: '0.2.0', needsPassword: false }

  it('a background check opens window 1 and waits; it is also kept for a window that loads late', async () => {
    const s = setup([linuxFeed('0.2.0')], deb)
    await s.updater.checkNow()
    expect(s.prompts).toEqual([available])
    expect(s.updater.prompt()).toEqual(available)
    expect(s.notes).toEqual([])
  })

  it('"Download update" in window 1 downloads, then opens window 2 with the password warning', async () => {
    const s = setup([linuxFeed('0.2.0'), linuxFeed('0.2.0')], deb)
    await s.updater.checkNow()
    await s.updater.download({ fromPrompt: true })
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: true })
    expect(s.prompts).toEqual([available, { kind: 'ready', version: '0.2.0', needsPassword: true }])
    await s.updater.install()
    expect(s.native.installs).toBe(1)
  })

  it('window 2 opens even for a version the person said later to, since they just asked for it', async () => {
    const s = setup([linuxFeed('0.2.0')], deb)
    s.updater.later('0.2.0')
    await s.updater.download({ fromPrompt: true })
    expect(s.prompts).toEqual([{ kind: 'ready', version: '0.2.0', needsPassword: true }])
  })

  it('"Download update" in Settings downloads without opening window 2 (Settings shows Install)', async () => {
    const s = setup([linuxFeed('0.2.0')], deb)
    await s.updater.download({ fromPrompt: false })
    expect(s.updater.status()).toMatchObject({ state: 'ready' })
    expect(s.prompts).toEqual([])
  })

  it('a check started in Settings shows the new version there and opens no window', async () => {
    const s = setup([linuxFeed('0.2.0')], deb)
    await s.updater.checkNow({ manual: true })
    expect(s.updater.status()).toEqual({ state: 'available', version: '0.2.0' })
    expect(s.prompts).toEqual([])
  })

  it('"Remind me later": quiet for that version for two hours, then asks again by itself', async () => {
    vi.useFakeTimers()
    try {
      const s = setup([linuxFeed('0.2.0'), linuxFeed('0.2.0')], deb)
      await s.updater.checkNow()
      s.updater.later('0.2.0')
      expect(s.updater.prompt()).toBeNull()

      s.clock.now += CHECK_EVERY_MS
      await s.updater.checkNow()
      expect(s.prompts).toHaveLength(1)

      s.clock.now += REMIND_AFTER_MS - CHECK_EVERY_MS
      await vi.advanceTimersByTimeAsync(REMIND_AFTER_MS)
      expect(s.prompts).toEqual([available, available])
    } finally {
      vi.useRealTimers()
    }
  })

  it('"Remind me later" asks again at the next launch, even before that', async () => {
    const ignored = { version: null }
    const first = setup([linuxFeed('0.2.0')], deb, undefined, undefined, ignored)
    await first.updater.checkNow()
    first.updater.later('0.2.0')
    const next = setup([linuxFeed('0.2.0')], deb, undefined, undefined, ignored)
    await next.updater.checkNow()
    expect(next.prompts).toEqual([available])
  })

  it('"Remind me later" does not hold back a newer version', async () => {
    const s = setup([linuxFeed('0.3.0')], deb, { version: '0.3.0' })
    s.updater.later('0.2.0')
    await s.updater.checkNow()
    expect(s.prompts).toEqual([{ kind: 'available', version: '0.3.0', needsPassword: false }])
  })

  it('"Ignore this update": stored, never asked again for that version, across launches; Settings still sees it', async () => {
    const ignored: { version: string | null } = { version: null }
    const s = setup([linuxFeed('0.2.0'), linuxFeed('0.2.0')], deb, undefined, undefined, ignored)
    await s.updater.checkNow()
    s.updater.ignore('0.2.0')
    expect(ignored.version).toBe('0.2.0')
    expect(s.updater.prompt()).toBeNull()
    s.clock.now += 2 * REMIND_AFTER_MS
    await s.updater.checkNow()
    expect(s.prompts).toHaveLength(1)
    expect(s.updater.status()).toEqual({ state: 'available', version: '0.2.0' })

    const next = setup([linuxFeed('0.2.0')], deb, undefined, undefined, ignored)
    await next.updater.checkNow()
    expect(next.prompts).toEqual([])
  })

  it('"Ignore this update" does not hold back a newer version', async () => {
    const s = setup([linuxFeed('0.3.0')], deb, { version: '0.3.0' }, undefined, { version: '0.2.0' })
    await s.updater.checkNow()
    expect(s.prompts).toEqual([{ kind: 'available', version: '0.3.0', needsPassword: false }])
  })

  it('window 2 "Remind me later" asks again after two hours with Install now', async () => {
    vi.useFakeTimers()
    try {
      const s = setup([linuxFeed('0.2.0')], deb)
      await s.updater.download({ fromPrompt: true })
      s.updater.later('0.2.0')
      s.clock.now += REMIND_AFTER_MS
      await vi.advanceTimersByTimeAsync(REMIND_AFTER_MS)
      expect(s.prompts).toEqual([
        { kind: 'ready', version: '0.2.0', needsPassword: true },
        { kind: 'ready', version: '0.2.0', needsPassword: true }
      ])
    } finally {
      vi.useRealTimers()
    }
  })

  it('an ignored newer version does not take the place of the update that waits', async () => {
    const s = setup([linuxFeed('0.2.0'), linuxFeed('0.3.0')], deb, undefined, undefined, { version: '0.3.0' })
    await s.updater.download({ fromPrompt: true })
    await s.updater.checkNow()
    expect(s.updater.status()).toMatchObject({ state: 'ready', version: '0.2.0' })
  })

  it('no check runs while the password window is open', async () => {
    const password = Promise.withResolvers<number>()
    const s = setup([linuxFeed('0.2.0')], {
      ...deb,
      ownInstall: async () => ({ helper: true, policy: true, pkexec: '/usr/bin/pkexec' }),
      run: () => password.promise
    })
    await s.updater.download({ fromPrompt: true })
    const install = s.updater.install()
    await s.updater.checkNow()
    expect(s.requests.requests).toHaveLength(1)
    password.resolve(126)
    await install
  })

  it('a download asked for during a background check waits for it, then runs', async () => {
    const s = setup([linuxFeed('0.2.0'), linuxFeed('0.2.0')], deb)
    const background = s.updater.checkNow()
    await s.updater.download({ fromPrompt: true })
    await background
    expect(s.updater.status()).toMatchObject({ state: 'ready' })
    s.requests.assertDone()
  })
})

describe('a restart never interrupts a download', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('is refused while something downloads, then offered again once the downloads are over', async () => {
    const s = setup([winFeed('0.2.0')])
    await s.updater.checkNow()
    s.downloads.running = true
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
    expect(s.native.installs).toBe(0)
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: false, waitsForDownloads: true })

    // One download ends and the next in the queue starts at once: not over yet.
    s.downloads.running = false
    s.downloads.changed()
    s.downloads.running = true
    await vi.advanceTimersByTimeAsync(DOWNLOADS_OVER_MS)
    expect(s.notes).toHaveLength(1)

    s.downloads.running = false
    s.downloads.changed()
    await vi.advanceTimersByTimeAsync(DOWNLOADS_OVER_MS)
    expect(s.notes).toHaveLength(2)
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: false })
    await s.updater.install()
    expect(s.native.installs).toBe(1)
  })

  it('opens the install window again, even after it was closed in the meantime', async () => {
    const s = setup([linuxFeed('0.2.0')], { platform: 'linux', packageType: 'deb' })
    await s.updater.download({ fromPrompt: true })
    s.downloads.running = true
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'SERVICE_BUSY' })
    s.updater.later('0.2.0')
    s.downloads.running = false
    s.downloads.changed()
    await vi.advanceTimersByTimeAsync(DOWNLOADS_OVER_MS)
    expect(s.prompts.map((p) => p.kind)).toEqual(['ready', 'ready'])
  })

  it('downloads that end say nothing when nobody asked to install', async () => {
    const s = setup([winFeed('0.2.0')])
    await s.updater.checkNow()
    s.downloads.changed()
    await vi.advanceTimersByTimeAsync(DOWNLOADS_OVER_MS)
    expect(s.notes).toHaveLength(1)
  })
})

describe('start', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('leaves ten minutes between the end of a slow check and the next one', async () => {
    const slow = Promise.withResolvers<void>()
    const native = fakeNative({ version: '0.2.0' })
    native.check = async () => (await slow.promise, null)
    const s = setup([winFeed('0.2.0'), winFeed('0.1.0')], { native: () => native })
    s.updater.start()
    await vi.advanceTimersByTimeAsync(3 * CHECK_EVERY_MS)
    slow.resolve()
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS - 1)
    expect(s.requests.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    expect(s.requests.requests).toHaveLength(2)
  })

  it('checks at startup and every ten minutes', async () => {
    const s = setup([winFeed('0.1.0'), winFeed('0.1.0'), winFeed('0.1.0')])
    s.updater.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.requests.requests).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS)
    expect(s.requests.requests).toHaveLength(2)
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS)
    expect(s.requests.requests).toHaveLength(3)
  })

  it('starting twice does not double the schedule', async () => {
    const s = setup([winFeed('0.1.0'), winFeed('0.1.0')])
    s.updater.start()
    s.updater.start()
    await vi.advanceTimersByTimeAsync(CHECK_EVERY_MS)
    expect(s.requests.requests).toHaveLength(2)
  })

  it('a nudge checks now (and opens the window) once ten minutes passed since the last check', async () => {
    const s = setup([linuxFeed('0.1.0'), linuxFeed('0.2.0')], { platform: 'linux', packageType: 'deb' })
    s.updater.nudge()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.requests.requests).toHaveLength(0)

    s.updater.start()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.requests.requests).toHaveLength(1)
    s.clock.now += CHECK_EVERY_MS - 1
    s.updater.nudge()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.requests.requests).toHaveLength(1)

    s.clock.now += 1
    s.updater.nudge()
    await vi.advanceTimersByTimeAsync(0)
    expect(s.requests.requests).toHaveLength(2)
    expect(s.prompts).toEqual([{ kind: 'available', version: '0.2.0', needsPassword: false }])
  })
})

describe('deb / rpm / Arch install through babidiboo\'s own password window', () => {
  const own: OwnInstallFacts = { helper: true, policy: true, pkexec: '/usr/bin/pkexec' }

  function ownSetup(packageType: string, exitCode: number | null, facts = own) {
    const runs: { command: string; args: string[] }[] = []
    let relaunches = 0
    const s = setup([linuxFeed('0.2.0')], {
      platform: 'linux',
      packageType,
      ownInstall: async () => facts,
      run: async (command, args) => (runs.push({ command, args }), exitCode),
      relaunch: () => void relaunches++
    })
    return { s, runs, relaunches: () => relaunches }
  }

  it.each(['deb', 'rpm', 'pacman'])('%s: pkexec runs the helper on the downloaded file, then the app restarts', async (packageType) => {
    const { s, runs, relaunches } = ownSetup(packageType, 0)
    await s.updater.download({ fromPrompt: true })
    await s.updater.install()
    expect(runs).toEqual([{ command: '/usr/bin/pkexec', args: ['--disable-internal-agent', '/opt/babidiboo/resources/install-update.sh', packageType, '/cache/pending/update.pkg'] }])
    expect(relaunches()).toBe(1)
    expect(s.native.installs).toBe(0)
  })

  it('closing the password window (exit 126) is no failure: the update stays ready, no restart', async () => {
    const { s, runs, relaunches } = ownSetup('deb', 126)
    await s.updater.download({ fromPrompt: true })
    await s.updater.install()
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: true })
    expect(relaunches()).toBe(0)
    // It can be tried again.
    await s.updater.install()
    expect(runs).toHaveLength(2)
  })

  it.each([1, 2, 127, null])('exit %s: install fails and the update stays ready with installFailed', async (code) => {
    const { s, relaunches } = ownSetup('rpm', code)
    await s.updater.download({ fromPrompt: true })
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'INTERNAL' })
    expect(s.updater.status()).toEqual({ state: 'ready', version: '0.2.0', needsPassword: true, installFailed: true })
    expect(relaunches()).toBe(0)
  })

  it('when pkexec cannot start, install fails the same way', async () => {
    const s = setup([linuxFeed('0.2.0')], {
      platform: 'linux',
      packageType: 'pacman',
      ownInstall: async () => own,
      run: async () => {
        throw new Error('spawn /usr/bin/pkexec ENOENT')
      }
    })
    await s.updater.download({ fromPrompt: true })
    await expect(s.updater.install()).rejects.toMatchObject({ code: 'INTERNAL', message: 'spawn /usr/bin/pkexec ENOENT' })
    expect(s.updater.status()).toMatchObject({ state: 'ready', installFailed: true })
  })

  it.each([
    ['no trusted helper', { ...own, helper: false }],
    ['no polkit action', { ...own, policy: false }],
    ['no pkexec', { ...own, pkexec: null }]
  ])('with %s, electron-updater installs as before', async (_name, facts) => {
    const { s, runs, relaunches } = ownSetup('deb', 0, facts)
    await s.updater.download({ fromPrompt: true })
    await s.updater.install()
    expect(runs).toEqual([])
    expect(relaunches()).toBe(0)
    expect(s.native.installs).toBe(1)
  })
})
