// Builds the torrent helper (helpers/torrent) and puts it where the app looks for it:
// resources/bin/babidiboo-torrent-<platform>-<arch>[.exe]. Needs a Rust toolchain.
//   pnpm build:helper                     host system
//   pnpm build:helper --target <triple>   cross build; the file is named after the target
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dropCompilerNote } from './compiler-note.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const manifest = join(root, 'helpers', 'torrent', 'Cargo.toml')

const targetFlag = process.argv.indexOf('--target')
const triple = targetFlag === -1 ? null : process.argv[targetFlag + 1]
if (targetFlag !== -1 && !triple) {
  console.error('--target needs a Rust target triple, e.g. aarch64-apple-darwin')
  process.exit(2)
}

/** Node's platform / arch names for a Rust triple (the app looks the file up by those). */
function nodeNames(triple) {
  const arch = triple.startsWith('aarch64') ? 'arm64' : triple.startsWith('x86_64') ? 'x64' : triple.split('-')[0]
  const platform = triple.includes('apple-darwin') ? 'darwin' : triple.includes('windows') ? 'win32' : 'linux'
  return { platform, arch }
}

const { platform, arch } = triple ? nodeNames(triple) : { platform: process.platform, arch: process.arch }
const exe = platform === 'win32' ? '.exe' : ''

/**
 * Rust embeds source paths (panic messages, tracing events) in the binary, which would leak the
 * build machine's user name and directories. Rewrite the three roots rustc can see: the project,
 * $CARGO_HOME (dependency sources) and the rustc sysroot. Passed encoded, so paths with spaces work.
 * Whatever the caller already put in CARGO_ENCODED_RUSTFLAGS / RUSTFLAGS is kept.
 */
function remapFlags() {
  const cargoHome = process.env.CARGO_HOME || join(homedir(), '.cargo')
  const sysroot = spawnSync('rustc', ['--print', 'sysroot'], { encoding: 'utf8' })
  const roots = [
    [root, '/babidiboo'],
    [cargoHome, '/cargo']
  ]
  if (sysroot.status === 0 && sysroot.stdout.trim()) roots.push([sysroot.stdout.trim(), '/rust'])
  const own = roots.map(([from, to]) => `--remap-path-prefix=${from}=${to}`)
  // MinGW's linker stamps the build moment into the PE header; the release must not say when it was made.
  if (triple?.endsWith('windows-gnu')) own.push('-Clink-arg=-Wl,--no-insert-timestamp')
  const inherited = process.env.CARGO_ENCODED_RUSTFLAGS ?? (process.env.RUSTFLAGS ?? '').split(/\s+/).filter(Boolean).join('\x1f')
  return [inherited, ...own].filter(Boolean).join('\x1f')
}

const args = ['build', '--release', '--locked', '--manifest-path', manifest]
if (triple) args.push('--target', triple)
const env = { ...process.env, CARGO_ENCODED_RUSTFLAGS: remapFlags() }
delete env.RUSTFLAGS
const build = spawnSync('cargo', args, { stdio: 'inherit', cwd: root, env })
if (build.error) {
  console.error(`Could not run cargo (${build.error.message}). Install Rust from https://rustup.rs and try again.`)
  process.exit(1)
}
if (build.status !== 0) process.exit(build.status ?? 1)

const built = join(dirname(manifest), 'target', ...(triple ? [triple] : []), 'release', `babidiboo-torrent${exe}`)
if (!existsSync(built)) {
  console.error(`The build finished but ${built} is not there.`)
  process.exit(1)
}
const outDir = join(root, 'resources', 'bin')
mkdirSync(outDir, { recursive: true })
const out = join(outDir, `babidiboo-torrent-${platform}-${arch}${exe}`)
copyFileSync(built, out)
dropCompilerNote(out, platform)
console.log(`Torrent helper ready: ${out}`)
