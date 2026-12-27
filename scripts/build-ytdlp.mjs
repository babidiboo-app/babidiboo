// Fetches the latest stable yt-dlp for one system and puts it where the app looks for it:
// resources/bin/yt-dlp-<version>-<platform>-<arch>[.exe]. The app reads the version from that name and
// uses this copy until it has downloaded a newer one (src/main/services/music-fetch/ytdlp-install.ts).
//   pnpm build:ytdlp                     host system
//   pnpm build:ytdlp --target <p>-<a>    another one: linux-x64, win32-x64, darwin-x64, darwin-arm64
//   pnpm build:ytdlp --latest            prints the latest stable version and fetches nothing
//
// No version is written in the repository, so every build carries the newest. YTDLP_VERSION asks for one:
// a release sets it once so that all its packages, built on two machines, hold the same.
// The file is checked against the release's own SHA2-256SUMS.
import { createHash } from 'node:crypto'
import { mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases'
/** Ours to yt-dlp's names; the app's own table is assetName() in ytdlp-install.ts. */
const TARGETS = {
  'linux-x64': 'yt-dlp_linux',
  'win32-x64': 'yt-dlp.exe',
  'darwin-x64': 'yt-dlp_macos',
  'darwin-arm64': 'yt-dlp_macos'
}

const { values } = parseArgs({ options: { target: { type: 'string', default: `${process.platform}-${process.arch}` }, latest: { type: 'boolean', default: false } } })
const asset = TARGETS[values.target]
if (!asset) {
  console.error(`No yt-dlp for ${values.target}. Known targets: ${Object.keys(TARGETS).join(', ')}`)
  process.exit(2)
}

/** One request, tried again after a network failure, a rate limit or a busy server. */
async function get(url, redirect = 'follow') {
  for (let attempt = 1; ; attempt++) {
    let problem
    let wait = 5_000 * 3 ** (attempt - 1)
    try {
      const response = await fetch(url, { redirect, headers: { 'user-agent': 'babidiboo-build' }, signal: AbortSignal.timeout(300_000) })
      if (response.ok || (redirect === 'manual' && response.status === 302)) return { location: response.headers.get('location'), body: Buffer.from(await response.arrayBuffer()) }
      problem = `HTTP ${response.status}`
      if (response.status !== 429 && response.status < 500) attempt = Infinity
      const asked = Number(response.headers.get('retry-after'))
      if (asked > 0) wait = Math.min(asked * 1000, 300_000)
    } catch (error) {
      problem = error.cause?.message ?? error.message
    }
    if (attempt >= 4) throw new Error(`${url}: ${problem}`)
    await delay(wait)
  }
}

try {
  const version = process.env.YTDLP_VERSION || /\/releases\/tag\/([^/]+)$/.exec((await get(`${RELEASES}/latest`, 'manual')).location ?? '')?.[1]
  if (!/^\d{4}(\.\d+)+$/.test(version ?? '')) throw new Error(`"${version}" is not a yt-dlp version`)
  if (values.latest) {
    console.log(version)
    process.exit(0)
  }

  const from = `${RELEASES}/download/${version}`
  const sums = (await get(`${from}/SHA2-256SUMS`)).body.toString('utf8')
  const expected = sums.split('\n').map((line) => line.trim().split(/\s+\*?/)).find(([, name]) => name === asset)?.[0]
  if (!expected) throw new Error(`yt-dlp ${version} lists no checksum for ${asset}`)
  const { body } = await get(`${from}/${asset}`)
  if (createHash('sha256').update(body).digest('hex') !== expected.toLowerCase()) throw new Error(`${asset} of yt-dlp ${version} does not match its published checksum`)

  const bin = join(dirname(fileURLToPath(import.meta.url)), '..', 'resources', 'bin')
  const suffix = `-${values.target}${values.target.startsWith('win32') ? '.exe' : ''}`
  mkdirSync(bin, { recursive: true })
  // One version per system: the packages take every file of theirs in this folder.
  for (const name of readdirSync(bin)) if (name.startsWith('yt-dlp-') && name.endsWith(suffix)) rmSync(join(bin, name))
  const out = join(bin, `yt-dlp-${version}${suffix}`)
  writeFileSync(out, body, { mode: 0o755 })
  console.log(`yt-dlp ready: ${out}`)
} catch (error) {
  console.error(`Could not get yt-dlp: ${error.message}`)
  process.exit(1)
}
