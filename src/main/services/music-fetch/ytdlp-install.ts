// yt-dlp's own binary, kept in the app's data folder and updated from yt-dlp's GitHub releases
// without an app release (SPEC "yt-dlp keeps itself up to date"). Downloaded on first use, checked
// at most once a day, verified against the release's SHA2-256SUMS and run once before it replaces
// the old one. A download is never swapped in while a yt-dlp process is running.
import { createHash } from 'node:crypto'
import { chmod, mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '@shared/errors'
import type { Db } from '../../db/database'
import type { PoliteClient } from '../../http/polite'
import type { RunProcess } from '../audio/process'

const RELEASES_URL = 'https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest'
export const CHECK_EVERY_MS = 24 * 60 * 60_000
/** After a failed check (offline, GitHub busy) wait this long before asking again. */
export const RETRY_AFTER_FAILURE_MS = 60 * 60_000

/** yt-dlp's self-updating standalone build for a platform (the unpacked zip builds cannot update). */
export function assetName(platform: NodeJS.Platform, arch: string): string {
  if (platform === 'linux' && arch === 'x64') return 'yt-dlp_linux'
  if (platform === 'linux' && arch === 'arm64') return 'yt-dlp_linux_aarch64'
  if (platform === 'darwin') return 'yt-dlp_macos'
  if (platform === 'win32' && arch === 'x64') return 'yt-dlp.exe'
  if (platform === 'win32' && arch === 'arm64') return 'yt-dlp_arm64.exe'
  if (platform === 'win32' && arch === 'ia32') return 'yt-dlp_x86.exe'
  throw new AppError('INTERNAL', `No yt-dlp build for ${platform}/${arch}`)
}

/** yt-dlp versions are dates: "2026.08.19", "2026.08.19.232512". True when `latest` is strictly newer. */
export function isNewerVersion(latest: string, installed: string): boolean {
  const a = latest.split('.').map(Number)
  const b = installed.split('.').map(Number)
  if (a.some(Number.isNaN) || b.some(Number.isNaN)) return latest !== installed
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

export interface InstallState {
  /** null: no usable binary in the data folder. */
  installedVersion: string | null
  lastCheckedAt: number | null
  lastAttemptAt: number | null
}

/** Whether to ask GitHub now. A missing binary is always checked for (it is needed); otherwise daily, and not right after a failure. */
export function shouldCheck(state: InstallState, now: number): boolean {
  if (state.installedVersion === null) return true
  if (state.lastAttemptAt !== null && now - state.lastAttemptAt < RETRY_AFTER_FAILURE_MS) return false
  return state.lastCheckedAt === null || now - state.lastCheckedAt >= CHECK_EVERY_MS
}

export function shouldInstall(state: InstallState, latest: string): boolean {
  return state.installedVersion === null || isNewerVersion(latest, state.installedVersion)
}

interface GithubRelease {
  tag_name: string
  assets: { name: string; browser_download_url: string }[]
}

export interface YtDlpInstallOptions {
  db: Db
  http: PoliteClient
  /** Writable folder for the binary (inside userData; the app's resources folder is read-only when installed). */
  dir: string
  run: RunProcess
  platform: NodeJS.Platform
  arch: string
  now: () => number
}

export interface YtDlpInstall {
  /** Path of the binary once it exists. */
  readonly path: string
  /** First use: downloads yt-dlp when missing. Otherwise a due check runs and updates. Safe to call at any time and from anywhere. */
  ensure(): Promise<void>
  /** Runs `fn` with the binary, holding it in place: an update waits until no run is active. */
  lease<T>(fn: (binary: string) => Promise<T>): Promise<T>
}

export function createYtDlpInstall(options: YtDlpInstallOptions): YtDlpInstall {
  const { db, http, dir, run, platform, arch, now } = options
  const path = join(dir, platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp')
  const readKv = db.prepare("SELECT value FROM kv WHERE namespace = 'ytdlp' AND key = ?")
  const writeKv = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('ytdlp', ?, ?, ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
  const get = (key: string): string | null => (readKv.get(key) as { value: string } | undefined)?.value ?? null
  const set = (key: string, value: string): void => void writeKv.run(key, value, new Date(now()).toISOString())
  const getTime = (key: string): number | null => {
    const value = get(key)
    return value === null ? null : Number(value)
  }

  async function readState(): Promise<InstallState> {
    const present = await stat(path).then(
      (info) => info.isFile(),
      () => false
    )
    return {
      installedVersion: present ? get('version') : null,
      lastCheckedAt: getTime('checkedAt'),
      lastAttemptAt: getTime('attemptAt')
    }
  }

  // Runs: how many yt-dlp processes are using the binary; updating: a swap is wanted or underway.
  let runs = 0
  let updating: Promise<void> | null = null
  let idle: (() => void) | null = null

  async function install(release: GithubRelease): Promise<void> {
    const name = assetName(platform, arch)
    const asset = release.assets.find((candidate) => candidate.name === name)
    const sums = release.assets.find((candidate) => candidate.name === 'SHA2-256SUMS')
    if (!asset || !sums) throw new AppError('NOT_FOUND', `yt-dlp ${release.tag_name} has no ${asset ? 'checksum list' : name}`)
    const expected = (await http.text({ url: sums.browser_download_url }))
      .split('\n')
      .map((line) => /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim()))
      .find((match) => match?.[2] === name)?.[1]
    if (!expected) throw new AppError('NOT_FOUND', `No checksum for ${name} in yt-dlp ${release.tag_name}`)
    const response = await http.request({ url: asset.browser_download_url })
    if (response.status !== 200) throw new AppError('NETWORK', `yt-dlp download answered HTTP ${response.status}`)
    const actual = createHash('sha256').update(response.body).digest('hex')
    if (actual !== expected.toLowerCase()) throw new AppError('NETWORK', 'The yt-dlp download is damaged (checksum mismatch)')

    await mkdir(dir, { recursive: true })
    const fresh = `${path}.new`
    await writeFile(fresh, response.body)
    try {
      await chmod(fresh, 0o755)
      let printed = ''
      const code = await run({ command: fresh, args: ['--version'], onStdoutLine: (line) => (printed += line.trim()) })
      if (code !== 0 || printed !== release.tag_name) throw new AppError('INTERNAL', `The new yt-dlp does not run (said "${printed}")`)
      // Nothing may be running it while it is replaced (Windows refuses; elsewhere it is just tidy).
      if (runs > 0) {
        const gate = Promise.withResolvers<void>()
        idle = gate.resolve
        await gate.promise
      }
      await rename(fresh, path)
    } catch (error) {
      await rm(fresh, { force: true })
      throw error
    }
    set('version', release.tag_name)
  }

  async function check(): Promise<void> {
    const state = await readState()
    if (!shouldCheck(state, now())) return
    set('attemptAt', String(now()))
    try {
      const release = await http.json<GithubRelease>({
        url: RELEASES_URL,
        headers: { accept: 'application/vnd.github+json' }
      })
      if (shouldInstall(state, release.tag_name)) await install(release)
      set('checkedAt', String(now()))
    } catch (error) {
      // An old yt-dlp that still runs beats no music: only a missing binary is an error.
      if (state.installedVersion === null) throw error
    }
  }

  return {
    path,
    ensure() {
      updating ??= check().finally(() => {
        updating = null
      })
      return updating
    },
    async lease(fn) {
      while (updating) await updating.catch(() => undefined)
      runs++
      try {
        return await fn(path)
      } finally {
        runs--
        if (runs === 0) idle?.()
      }
    }
  }
}
