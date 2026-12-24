// Builds lyrebird, the Tor Project's pluggable-transport program (obfs4, snowflake), which the
// helper's Tor starts on networks that block Tor (helpers/torrent/src/bridges.rs), and puts it
// where the app looks for it: resources/bin/lyrebird-<platform>-<arch>[.exe]. Needs Go.
//   pnpm build:transport                     host system (also runs the DNS tests below)
//   pnpm build:transport --target <p>-<a>    cross build: linux-x64, win32-x64, darwin-x64, darwin-arm64
//
// The source comes through Go's module proxy, checked against Go's public checksum database. One
// file is added to it before building: helpers/transport/babidiboo_dns.go, which sends every name
// lyrebird looks up to the app's private DNS (BABIDIBOO_DOH) instead of the computer's resolver.
// Its go.mod and go.sum are replaced by helpers/transport/lyrebird.go.mod and .go.sum: lyrebird's
// own, with every dependency raised to the latest stable release except pion/webrtc, ice, srtp
// and turn, held at their last releases on pion/transport/v4 (later ones moved to
// pion/transport/v5, which the snowflake client of this lyrebird does not build against). To redo
// them on a lyrebird upgrade, in a writable copy of the module: `go get` each module of its go.mod
// `@latest` (for those four, the newest release with which `go build ./...` still passes),
// `go mod tidy`, `go test ./...`, then copy go.mod (behind the two comment lines naming REVISION)
// and go.sum back.
// Pure Go (no C compiler), so every system builds from any machine.
import { spawnSync } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** lyrebird 0.10.2 (2026-12-17). Its tags have no `v`, so Go only knows it by this pseudo-version. */
const MODULE = 'gitlab.torproject.org/tpo/anti-censorship/pluggable-transports/lyrebird'
const REVISION = 'v0.0.0-20261217175654-0b5d00a0abb2'
const VERSION = '0.10.2'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')

const GO_NAMES = {
  'linux-x64': ['linux', 'amd64'],
  'win32-x64': ['windows', 'amd64'],
  'darwin-x64': ['darwin', 'amd64'],
  'darwin-arm64': ['darwin', 'arm64']
}

const targetFlag = process.argv.indexOf('--target')
const target = targetFlag === -1 ? `${process.platform}-${process.arch}` : process.argv[targetFlag + 1]
if (!GO_NAMES[target]) {
  console.error(`--target must be one of ${Object.keys(GO_NAMES).join(', ')}`)
  process.exit(2)
}
const [platform, arch] = target.split('-')
const [goos, goarch] = GO_NAMES[target]

function go(args, options = {}) {
  const result = spawnSync('go', args, { encoding: 'utf8', stdio: options.capture ? ['ignore', 'pipe', 'inherit'] : 'inherit', ...options })
  if (result.error) {
    console.error(`Could not run go (${result.error.message}). Install Go from https://go.dev/dl/ and try again.`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
  return result.stdout
}

// Download (or reuse) the module; `go mod download` verifies it against sum.golang.org.
const download = JSON.parse(go(['mod', 'download', '-json', `${MODULE}@${REVISION}`], { capture: true, cwd: tmpdir() }))
if (download.Error || !download.Dir) {
  console.error(`Could not download lyrebird: ${download.Error ?? 'no folder'}`)
  process.exit(1)
}

// The module cache is read-only: build from a writable copy with our file added.
const work = mkdtempSync(join(tmpdir(), 'lyrebird-'))
try {
  cpSync(download.Dir, work, { recursive: true })
  const makeWritable = (path) => {
    chmodSync(path, statSync(path).isDirectory() ? 0o755 : 0o644)
    if (statSync(path).isDirectory()) for (const entry of readdirSync(path)) makeWritable(join(path, entry))
  }
  makeWritable(work)
  const cmd = join(work, 'cmd', 'lyrebird')
  const transport = join(root, 'helpers', 'transport')
  for (const file of ['babidiboo_dns.go', 'babidiboo_dns_test.go']) copyFileSync(join(transport, file), join(cmd, file))
  // The upgraded dependency set is made for this REVISION only: refuse a stale one.
  if (!readFileSync(join(transport, 'lyrebird.go.mod'), 'utf8').startsWith(`// lyrebird ${REVISION}:`)) {
    console.error(`helpers/transport/lyrebird.go.mod is not made for lyrebird ${REVISION}: redo it (see the top of this file).`)
    process.exit(1)
  }
  copyFileSync(join(transport, 'lyrebird.go.mod'), join(work, 'go.mod'))
  copyFileSync(join(transport, 'lyrebird.go.sum'), join(work, 'go.sum'))

  const env = { ...process.env, CGO_ENABLED: '0', GOFLAGS: '-mod=readonly', GOWORK: 'off' }
  if (targetFlag === -1) go(['test', '-count=1', '-run', 'BabidibooDNS', './cmd/lyrebird'], { cwd: work, env })

  const exe = platform === 'win32' ? '.exe' : ''
  const outDir = join(root, 'resources', 'bin')
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, `lyrebird-${platform}-${arch}${exe}`)
  // -trimpath and an empty build id: the binary names no folder of this machine and no build.
  go(['build', '-trimpath', '-buildvcs=false', '-ldflags', `-s -w -buildid= -X main.lyrebirdVersion=${VERSION}`, '-o', out, './cmd/lyrebird'], {
    cwd: work,
    env: { ...env, GOOS: goos, GOARCH: goarch }
  })
  if (!existsSync(out)) {
    console.error(`The build finished but ${out} is not there.`)
    process.exit(1)
  }
  console.log(`Transport ready: ${out}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
