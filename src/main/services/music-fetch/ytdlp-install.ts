// yt-dlp's own binary (SPEC "yt-dlp keeps itself up to date"). Every package ships the latest one at
// build time, so the first song needs no download. A newer one is then fetched from yt-dlp's GitHub
// releases into the app's data folder, without an app release: looked for at launch and every hour,
// verified against the release's SHA2-256SUMS and run once before it counts. The newer of the two
// copies is used. Each version is its own file, so a new one never waits for a running song and never
// delays one: the next song simply starts with it.
import { createHash } from 'node:crypto'
import { chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { AppError } from '@shared/errors'
import type { Db } from '../../db/database'
import type { PoliteClient } from '../../http/polite'
import type { RunProcess } from '../audio/process'

// The website, not api.github.com: the API allows 60 questions an hour per address, shared by everyone behind it.
const RELEASES_URL = 'https://github.com/yt-dlp/yt-dlp/releases'
/** From the end of one check to the next. */
export const CHECK_EVERY_MS = 60 * 60_000
/** Never two checks closer than this, however often the app is started. Also the first wait after a failed check; it doubles up to CHECK_EVERY_MS. */
export const MIN_GAP_MS = 10 * 60_000

/** yt-dlp's standalone build for a platform. */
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
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const diff = (a[i] ?? 0) - (b[i] ?? 0)
    if (diff !== 0) return diff > 0
  }
  return false
}

export interface YtDlpInstallOptions {
  db: Db
  http: PoliteClient
  /** Writable folder for downloaded copies (inside userData; the app's resources folder is read-only when installed). */
  dir: string
  /** The packages' helper programs: yt-dlp-<version>-<platform>-<arch>[.exe] (scripts/build-ytdlp.mjs). None in a development copy. */
  bundledDir: string
  run: RunProcess
  platform: NodeJS.Platform
  arch: string
  now: () => number
  /** Runs `fn` once after `ms`. */
  later: (fn: () => void, ms: number) => void
}

export interface YtDlpInstall {
  /** The newest copy on this computer. Downloads one, and fails when it cannot, only when there is none at all. */
  binary(): Promise<string>
  /** Looks for a newer yt-dlp now and from then on. Call once, at launch. */
  start(): void
}

interface Copy {
  version: string
  path: string
}

export function createYtDlpInstall(options: YtDlpInstallOptions): YtDlpInstall {
  const { db, http, dir, bundledDir, run, platform, arch, now, later } = options
  const exe = platform === 'win32' ? '.exe' : ''
  const readKv = db.prepare("SELECT value FROM kv WHERE namespace = 'ytdlp' AND key = 'attemptAt'")
  const writeKv = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('ytdlp', 'attemptAt', ?, ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )

  /** The copies in a folder named yt-dlp-<version><suffix>. */
  async function copies(folder: string, suffix: string): Promise<Copy[]> {
    const names = await readdir(folder).catch(() => [])
    return names
      .filter((name) => name.startsWith('yt-dlp-') && name.endsWith(suffix))
      .map((name) => ({ version: name.slice('yt-dlp-'.length, name.length - suffix.length), path: join(folder, name) }))
      .filter((copy) => /^\d+(\.\d+)+$/.test(copy.version))
  }

  async function newest(): Promise<Copy | null> {
    const all = [...(await copies(bundledDir, `-${platform}-${arch}${exe}`)), ...(await copies(dir, exe))]
    return all.reduce<Copy | null>((best, copy) => (best && !isNewerVersion(copy.version, best.version) ? best : copy), null)
  }

  /** Removes what earlier runs downloaded and is no longer the newest. Only before the first check: later, a song may be using an older copy. */
  let tidied: Promise<void> | null = null
  async function tidy(): Promise<void> {
    const keep = (await newest())?.path
    for (const name of await readdir(dir).catch(() => [])) {
      const path = join(dir, name)
      if (path !== keep) await rm(path, { force: true }).catch(() => undefined)
    }
  }

  // A build that does not run here is not downloaded again every hour: only its successor is, or a restart tries it again.
  let unusable: string | null = null

  async function download(version: string): Promise<void> {
    const name = assetName(platform, arch)
    const from = `${RELEASES_URL}/download/${version}`
    const expected = (await http.text({ url: `${from}/SHA2-256SUMS` }))
      .split('\n')
      .map((line) => /^([0-9a-f]{64})\s+\*?(\S+)$/i.exec(line.trim()))
      .find((match) => match?.[2] === name)?.[1]
    if (!expected) throw new AppError('NOT_FOUND', `No checksum for ${name} in yt-dlp ${version}`)
    const response = await http.request({ url: `${from}/${name}` })
    if (response.status !== 200) throw new AppError('NETWORK', `yt-dlp download answered HTTP ${response.status}`)
    const actual = createHash('sha256').update(response.body).digest('hex')
    if (actual !== expected.toLowerCase()) throw new AppError('NETWORK', 'The yt-dlp download is damaged (checksum mismatch)')

    await mkdir(dir, { recursive: true })
    const fresh = join(dir, `new${exe}`)
    try {
      await writeFile(fresh, response.body)
      await chmod(fresh, 0o755)
      let printed = ''
      const code = await run({ command: fresh, args: ['--version'], onStdoutLine: (line) => (printed += line.trim()) })
      if (code !== 0 || printed !== version) {
        unusable = version
        throw new AppError('INTERNAL', `The new yt-dlp does not run (said "${printed}")`)
      }
      await rename(fresh, join(dir, `yt-dlp-${version}${exe}`))
    } catch (error) {
      await rm(fresh, { force: true })
      throw error
    }
  }

  async function check(): Promise<void> {
    await (tidied ??= tidy())
    writeKv.run(String(now()), new Date(now()).toISOString())
    // Answers with a redirect to the latest stable release's page, whose address ends in its version.
    const { status, headers } = await http.request({ url: `${RELEASES_URL}/latest`, redirect: 'manual' })
    const latest = /\/releases\/tag\/(\d+(?:\.\d+)+)$/.exec(headers['location'] ?? '')?.[1]
    if (!latest) throw new AppError('NETWORK', `GitHub did not say which yt-dlp is the latest (HTTP ${status})`)
    const have = await newest()
    if (have && (latest === unusable || !isNewerVersion(latest, have.version))) return
    await download(latest)
  }

  let checking: Promise<void> | null = null
  /** One check at a time: a song that needs yt-dlp during a check waits for that one. */
  function refresh(): Promise<void> {
    checking ??= check().finally(() => {
      checking = null
    })
    return checking
  }

  let failures = 0
  async function tick(): Promise<void> {
    try {
      await refresh()
      failures = 0
    } catch (error) {
      failures++
      console.error('[music-fetch] could not look for a newer yt-dlp', error)
    }
    later(() => void tick(), failures ? Math.min(MIN_GAP_MS * 2 ** (failures - 1), CHECK_EVERY_MS) : CHECK_EVERY_MS)
  }

  return {
    async binary() {
      const have = await newest()
      if (have) return have.path
      await refresh()
      const got = await newest()
      if (!got) throw new AppError('INTERNAL', 'yt-dlp disappeared right after its download')
      return got.path
    },
    start() {
      void (async () => {
        const last = (readKv.get() as { value: string } | undefined)?.value
        const since = now() - Number(last ?? 0)
        // A clock set back makes `since` negative: that is no reason to wait.
        if (since >= 0 && since < MIN_GAP_MS && (await newest())) later(() => void tick(), MIN_GAP_MS - since)
        else await tick()
      })()
    }
  }
}
