import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { fakeRunner } from '@test/helpers/music-fetch'
import { createTestDb } from '@test/helpers/db'
import { replay, type ReplayStep } from '@test/helpers/http'
import { createPoliteClient } from '../../http/polite'
import {
  CHECK_EVERY_MS,
  RETRY_AFTER_FAILURE_MS,
  assetName,
  createYtDlpInstall,
  isNewerVersion,
  shouldCheck,
  shouldInstall,
  type InstallState
} from './ytdlp-install'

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

  it('refuses a computer yt-dlp has no self-updating build for', () => {
    expect(() => assetName('linux', 'riscv64')).toThrow(/No yt-dlp build/)
    expect(() => assetName('freebsd', 'x64')).toThrow()
  })
})

describe('versions', () => {
  it('compares dated versions by number, not by text', () => {
    expect(isNewerVersion('2026.09.01', '2026.08.19')).toBe(true)
    expect(isNewerVersion('2026.08.19', '2026.08.19')).toBe(false)
    expect(isNewerVersion('2026.08.19', '2026.09.01')).toBe(false)
    expect(isNewerVersion('2026.10.02', '2026.9.30')).toBe(true)
    expect(isNewerVersion('2026.08.19.232512', '2026.08.19')).toBe(true)
    expect(isNewerVersion('2026.08.19', '2026.08.19.232512')).toBe(false)
  })

  it('treats an unreadable version as "different means new"', () => {
    expect(isNewerVersion('nightly', '2026.08.19')).toBe(true)
    expect(isNewerVersion('2026.08.19', '2026.08.19')).toBe(false)
  })
})

describe('when to ask GitHub', () => {
  const now = 1_000_000_000_000
  const state = (over: Partial<InstallState>): InstallState => ({ installedVersion: '2026.08.19', lastCheckedAt: now - 1000, lastAttemptAt: now - 1000, ...over })

  it('always when yt-dlp is not installed, even right after a failed try', () => {
    expect(shouldCheck(state({ installedVersion: null, lastAttemptAt: now - 5 }), now)).toBe(true)
  })

  it('once a day when installed', () => {
    expect(shouldCheck(state({ lastCheckedAt: now - CHECK_EVERY_MS + 60_000 }), now)).toBe(false)
    expect(shouldCheck(state({ lastCheckedAt: now - CHECK_EVERY_MS, lastAttemptAt: now - CHECK_EVERY_MS }), now)).toBe(true)
    expect(shouldCheck(state({ lastCheckedAt: null, lastAttemptAt: null }), now)).toBe(true)
  })

  it('not again within an hour of a failed check', () => {
    const old = now - 3 * CHECK_EVERY_MS
    expect(shouldCheck(state({ lastCheckedAt: old, lastAttemptAt: now - RETRY_AFTER_FAILURE_MS + 1000 }), now)).toBe(false)
    expect(shouldCheck(state({ lastCheckedAt: old, lastAttemptAt: now - RETRY_AFTER_FAILURE_MS }), now)).toBe(true)
  })

  it('installs when missing or when GitHub has a newer one, never downgrades', () => {
    expect(shouldInstall(state({ installedVersion: null }), '2026.08.19')).toBe(true)
    expect(shouldInstall(state({}), '2026.09.01')).toBe(true)
    expect(shouldInstall(state({}), '2026.08.19')).toBe(false)
    expect(shouldInstall(state({}), '2026.07.01')).toBe(false)
  })
})

describe('installing and updating', () => {
  let dir: string
  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'babidiboo-ytdlp-'))
  })
  afterEach(() => rm(dir, { recursive: true, force: true }))

  const binary = (version: string): Uint8Array => new TextEncoder().encode(`#!/bin/sh\necho ${version}\n`)
  const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex')
  const release = (tag: string, name = 'yt-dlp_linux') => ({
    tag_name: tag,
    assets: [
      { name, browser_download_url: `https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/${name}` },
      { name: 'SHA2-256SUMS', browser_download_url: `https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/SHA2-256SUMS` }
    ]
  })
  const latest = (tag: string, name?: string): ReplayStep => ({ url: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', body: release(tag, name) })
  const sums = (tag: string, entries: [string, string][]): ReplayStep => ({
    url: `https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/SHA2-256SUMS`,
    body: entries.map(([hash, file]) => `${hash}  ${file}`).join('\n') + '\n'
  })
  const asset = (tag: string, bytes: Uint8Array, name = 'yt-dlp_linux'): ReplayStep => ({
    url: `https://github.com/yt-dlp/yt-dlp/releases/download/${tag}/${name}`,
    body: bytes
  })

  function setup(steps: ReplayStep[], clock = { now: 1_800_000_000_000 }) {
    const db = createTestDb()
    const script = replay(steps)
    const http = createPoliteClient({ transport: script.transport, sleep: async () => {}, maxRetries: 0 })
    // The new binary "runs" and says the version written in it.
        const selfTest = Promise.withResolvers<void>()
    const runner = fakeRunner(async (call) => {
      const version = /echo (\S+)/.exec(await readFile(call.command, 'utf8'))?.[1] ?? ''
      if (call.command.endsWith('.new') && version === '2026.09.02') selfTest.resolve()
      return { stdout: [version] }
    })
    const install = createYtDlpInstall({ db, http, dir, run: runner.run, platform: 'linux', arch: 'x64', now: () => clock.now })
    return { db, script, install, clock, runner, selfTested: selfTest.promise }
  }

  it('first use: downloads the build for this computer, checks its checksum, tests it, keeps it', async () => {
    const bytes = binary('2026.08.19')
    const { install, script, db, runner } = setup([latest('2026.08.19'), sums('2026.08.19', [['0'.repeat(64), 'yt-dlp'], [sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes)])
    await install.ensure()
    script.assertDone()
    expect(await readFile(install.path)).toEqual(Buffer.from(bytes))
    expect(runner.calls.map((c) => c.args)).toEqual([['--version']])
    expect(db.prepare("SELECT value FROM kv WHERE namespace = 'ytdlp' AND key = 'version'").get()).toEqual({ value: '2026.08.19' })
    expect(await readdir(dir)).toEqual(['yt-dlp'])
  })

  // Windows has no execute bit: any file there is runnable by name, so there is nothing to set.
  it.skipIf(process.platform === 'win32')('makes the downloaded file runnable', async () => {
    const bytes = binary('2026.08.19')
    const { install } = setup([latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes)])
    await install.ensure()
    const { mode } = await stat(install.path)
    expect(mode & 0o111).not.toBe(0)
  })

  it('refuses a download whose checksum does not match, and leaves nothing behind', async () => {
    const bytes = binary('2026.08.19')
    const { install } = setup([latest('2026.08.19'), sums('2026.08.19', [[sha(binary('other')), 'yt-dlp_linux']]), asset('2026.08.19', bytes)])
    await expect(install.ensure()).rejects.toThrow(/checksum/)
    expect(await readdir(dir)).toEqual([])
  })

  it('refuses a release with no checksum line for our build', async () => {
    const { install } = setup([latest('2026.08.19'), sums('2026.08.19', [['0'.repeat(64), 'yt-dlp']])])
    await expect(install.ensure()).rejects.toThrow(/No checksum/)
  })

  it('refuses a release that has no build for this computer', async () => {
    const { install } = setup([latest('2026.08.19', 'yt-dlp_macos')])
    await expect(install.ensure()).rejects.toThrow(/yt-dlp_linux/)
  })

  it('does not keep a new build that does not run or says another version', async () => {
    const bytes = binary('2026.08.18') // says 18, GitHub said 19
    const { install } = setup([latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes)])
    await expect(install.ensure()).rejects.toThrow(/does not run/)
    expect(await readdir(dir)).toEqual([])
  })

  it('does not even ask GitHub again within a day of the last check', async () => {
    const bytes = binary('2026.08.19')
    const clock = { now: 1_800_000_000_000 }
    const { install, script } = setup([latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes)], clock)
    await install.ensure()
    clock.now += CHECK_EVERY_MS - 1000
    await install.ensure()
    script.assertDone()
    expect(script.requests).toHaveLength(3)
  })

  it('a day later: asks GitHub, and downloads nothing when it is the same version', async () => {
    const bytes = binary('2026.08.19')
    const clock = { now: 1_800_000_000_000 }
    const { install, script } = setup([latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes), latest('2026.08.19')], clock)
    await install.ensure()
    clock.now += CHECK_EVERY_MS
    await install.ensure()
    script.assertDone()
  })

  it('a day later with a newer release: replaces the binary', async () => {
    const v1 = binary('2026.08.19')
    const v2 = binary('2026.09.02')
    const clock = { now: 1_800_000_000_000 }
    const { install, script, db } = setup(
      [
        latest('2026.08.19'), sums('2026.08.19', [[sha(v1), 'yt-dlp_linux']]), asset('2026.08.19', v1),
        latest('2026.09.02'), sums('2026.09.02', [[sha(v2), 'yt-dlp_linux']]), asset('2026.09.02', v2)
      ],
      clock
    )
    await install.ensure()
    clock.now += CHECK_EVERY_MS
    await install.ensure()
    script.assertDone()
    expect(await readFile(install.path)).toEqual(Buffer.from(v2))
    expect(db.prepare("SELECT value FROM kv WHERE namespace = 'ytdlp' AND key = 'version'").get()).toEqual({ value: '2026.09.02' })
  })

  it('keeps using the installed yt-dlp when the check fails, and waits an hour before trying again', async () => {
    const bytes = binary('2026.08.19')
    const clock = { now: 1_800_000_000_000 }
    const { install, script } = setup(
      [
        latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes),
        { url: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', status: 500 },
        latest('2026.08.19')
      ],
      clock
    )
    await install.ensure()
    clock.now += CHECK_EVERY_MS
    await expect(install.ensure()).resolves.toBeUndefined()
    clock.now += RETRY_AFTER_FAILURE_MS - 1000
    await install.ensure() // still inside the hour: no request
    expect(script.requests).toHaveLength(4)
    clock.now += 1000
    await install.ensure()
    script.assertDone()
  })

  it('fails when nothing is installed and GitHub cannot be reached', async () => {
    const { install } = setup([{ url: 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', fail: new Error('offline') }])
    await expect(install.ensure()).rejects.toMatchObject({ code: 'NETWORK' })
  })

  it('downloads again when the binary was deleted although the version is remembered', async () => {
    const bytes = binary('2026.08.19')
    const clock = { now: 1_800_000_000_000 }
    const { install, script } = setup(
      [latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes), latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes)],
      clock
    )
    await install.ensure()
    await rm(install.path)
    await install.ensure()
    script.assertDone()
    expect((await readFile(install.path)).length).toBe(bytes.length)
  })

  it('a replacement waits for the running yt-dlp, and a new run waits for the replacement', async () => {
    const v1 = binary('2026.08.19')
    const v2 = binary('2026.09.02')
    const clock = { now: 1_800_000_000_000 }
    const { install, selfTested } = setup(
      [
        latest('2026.08.19'), sums('2026.08.19', [[sha(v1), 'yt-dlp_linux']]), asset('2026.08.19', v1),
        latest('2026.09.02'), sums('2026.09.02', [[sha(v2), 'yt-dlp_linux']]), asset('2026.09.02', v2)
      ],
      clock
    )
    await install.ensure()
    clock.now += CHECK_EVERY_MS

    const version = async (path: string): Promise<string> => /echo (\S+)/.exec(await readFile(path, 'utf8'))?.[1] ?? ''
    const order: string[] = []
    const started = Promise.withResolvers<void>()
    const finish = Promise.withResolvers<void>()
    const running = install.lease(async (path) => {
      order.push(`run1 start ${await version(path)}`)
      started.resolve()
      await finish.promise
      order.push('run1 end')
    })
    await started.promise
    const updating = install.ensure().then(() => order.push('updated'))
    const next = install.lease(async (path) => {
      order.push(`run2 start ${await version(path)}`)
    })
    // The new build is downloaded and tested, and is only waiting for run 1 to let go.
    await selfTested
    await readFile(install.path)
    await readFile(install.path)
    expect(order).toEqual(['run1 start 2026.08.19'])
    expect(await version(install.path)).toBe('2026.08.19')
    finish.resolve()
    await Promise.all([running, updating, next])
    expect(order).toEqual(['run1 start 2026.08.19', 'run1 end', 'updated', 'run2 start 2026.09.02'])
  })

  it('a leftover half-written download from a crash does not block the next one', async () => {
    const bytes = binary('2026.08.19')
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'yt-dlp.new'), 'half')
    const { install } = setup([latest('2026.08.19'), sums('2026.08.19', [[sha(bytes), 'yt-dlp_linux']]), asset('2026.08.19', bytes)])
    await install.ensure()
    expect(await readdir(dir)).toEqual(['yt-dlp'])
  })
})
