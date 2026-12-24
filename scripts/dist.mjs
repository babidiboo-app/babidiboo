// Builds the installers for one system: pnpm dist:linux | dist:mac | dist:win (extra arguments go to
// electron-builder, e.g. `node scripts/dist.mjs linux deb` for just the .deb).
// A build must not say when (or where) it was made, so:
//   - SOURCE_DATE_EPOCH is the date of the commit being built (unless the caller sets it): the
//     packagers (fpm, mksquashfs, zip) stamp every file inside the installers with it, not with "now".
//   - electron-builder stamps the build moment as `releaseDate` into the update feed (latest*.yml);
//     electron-updater does not need it, so it is removed from the finished feeds.
//   - fpm ignores SOURCE_DATE_EPOCH for pacman packages (builddate, file times, .MTREE): they are
//     repacked with the commit date (scripts/repack-pacman.mjs, needs bsdtar).
//   - every AppImage is checked afterwards: its squashfs header must hold that same date. If the
//     tools could not fix it the build fails instead of shipping the moment it was packed.
//   - TZ is UTC: a zip's DOS times are written in local time next to their UTC copy, which would
//     give away the time zone of the machine that zipped (the macOS zips).
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, openSync, readdirSync, readFileSync, readSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { repackPacman } from './repack-pacman.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const platform = process.argv[2]
if (!['linux', 'mac', 'win'].includes(platform)) {
  console.error('Usage: node scripts/dist.mjs linux|mac|win')
  process.exit(2)
}

function run(cmd, args, env = process.env) {
  const bin = join(root, 'node_modules', '.bin', cmd)
  const result = spawnSync(bin, args, { cwd: root, stdio: 'inherit', env, shell: process.platform === 'win32' })
  if (result.error) {
    console.error(`Could not run ${cmd}: ${result.error.message}`)
    process.exit(1)
  }
  if (result.status !== 0) process.exit(result.status ?? 1)
}

let epoch = process.env.SOURCE_DATE_EPOCH
if (!epoch) {
  const commit = spawnSync('git', ['log', '-1', '--format=%ct'], { cwd: root, encoding: 'utf8' })
  epoch = commit.status === 0 ? commit.stdout.trim() : ''
}
if (!/^\d+$/.test(epoch ?? '')) {
  console.error('Cannot date the build from git. Set SOURCE_DATE_EPOCH (seconds since 1970) and run again.')
  process.exit(1)
}
const env = { ...process.env, SOURCE_DATE_EPOCH: epoch, TZ: 'UTC' }

run('electron-vite', ['build'], env)
// Nothing gets packaged that names its maker (scripts/check-traces.mjs --built).
const traces = spawnSync(process.execPath, [join(root, 'scripts', 'check-traces.mjs'), '--built'], { cwd: root, stdio: 'inherit', env })
if (traces.status !== 0) process.exit(1)
run('electron-builder', [`--${platform}`, ...process.argv.slice(3), '--publish', 'never'], env)

const dist = join(root, 'dist')
const repacked = new Map()
for (const name of readdirSync(dist).filter((file) => file.endsWith('.pacman'))) {
  const file = join(dist, name)
  repackPacman(file, epoch)
  const bytes = readFileSync(file)
  repacked.set(name, { sha512: createHash('sha512').update(bytes).digest('base64'), size: bytes.length })
}

// The feeds were written before the repack: give the repacked packages their new hash and size.
for (const name of readdirSync(dist).filter((file) => /^latest.*\.yml$/.test(file))) {
  const file = join(dist, name)
  let text = readFileSync(file, 'utf8').replace(/^releaseDate:.*\n?/m, '')
  for (const [pkg, { sha512, size }] of repacked) {
    const entry = new RegExp(`(- url: ${pkg.replaceAll('.', '\\.')}\\n\\s+sha512: )\\S+(\\n\\s+size: )\\d+`)
    if (!entry.test(text)) continue
    text = text.replace(entry, `$1${sha512}$2${size}`)
  }
  writeFileSync(file, text)
}

/**
 * The squashfs of an AppImage starts right after its ELF runtime, i.e. at the end of the runtime's
 * section header table; its superblock holds the creation time at byte 8.
 */
function appImageTime(file) {
  const fd = openSync(file, 'r')
  try {
    const elf = Buffer.alloc(64)
    readSync(fd, elf, 0, 64, 0)
    if (elf.toString('latin1', 0, 4) !== '\x7fELF' || elf[4] !== 2 || elf[5] !== 1) throw new Error('not a 64-bit little-endian ELF runtime')
    const offset = Number(elf.readBigUInt64LE(0x28)) + elf.readUInt16LE(0x3a) * elf.readUInt16LE(0x3c)
    const superblock = Buffer.alloc(12)
    readSync(fd, superblock, 0, 12, offset)
    if (superblock.toString('latin1', 0, 4) !== 'hsqs') throw new Error(`no squashfs at offset ${offset}`)
    return superblock.readUInt32LE(8)
  } finally {
    closeSync(fd)
  }
}

for (const name of readdirSync(dist).filter((file) => file.endsWith('.AppImage'))) {
  let time
  try {
    time = appImageTime(join(dist, name))
  } catch (error) {
    console.error(`Cannot read the creation time of ${name}: ${error.message}`)
    process.exit(1)
  }
  if (time !== Number(epoch)) {
    console.error(`${name} says it was packed at ${new Date(time * 1000).toISOString()}, not at the commit date (${new Date(Number(epoch) * 1000).toISOString()}). The AppImage tools ignored SOURCE_DATE_EPOCH; see toolsets.appimage in electron-builder.yml.`)
    process.exit(1)
  }
}
