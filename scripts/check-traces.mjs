// pnpm check:traces [dist folder]: opens every package in dist/ (Linux: AppImage, deb, rpm, pacman;
// Windows: the NSIS setup.exe; macOS: zip and dmg; the update feeds) down to the files inside app.asar,
// and fails when one of them points at the person or machine that made it: user name, host name,
// home folder, git identity and remote, the commit being built, mail addresses, time zones, absolute
// build paths, source maps with absolute paths, build times in rpm and PE headers.
// Run it after `pnpm dist:*`, before any release. Needs bsdtar (Linux packages, zip) and 7z (setup.exe,
// dmg) on PATH. Run it on every machine that built something, or pass that machine's names in TRACE_EXTRA.
//
// Nothing personal is written in here: the machine's own traces are read at run time (user, host,
// home, `git config`, `git remote`, HEAD). Add more with TRACE_EXTRA="first,second".
//
// Two tiers. Third-party files (Electron's own runtime, node_modules inside app.asar) legitimately
// hold their authors' addresses and names, so they are only searched for this machine's traces.
// Everything babidiboo makes (its code, metadata, desktop entry, helpers) is also searched for the
// generic patterns.
//
// TRACE_KEEP=<folder> keeps every package opened there (<folder>/<package>/…, each app.asar's files
// in app.asar.d next to it) instead of deleting it: scripts/release/audit-anonymity.mjs reads them.
//
// --tree <folder>: a source tree (scripts/public/make-tree.mjs writes the public one), every file
// searched as babidiboo's own, plus any v3 onion or Cloudflare Workers address (the public source
// names only GitHub).
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir, hostname, tmpdir, userInfo } from 'node:os'
import { basename, dirname, join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gunzipSync } from 'node:zlib'

const keep = process.env.TRACE_KEEP || null
/** Removes an opened package, or moves it to TRACE_KEEP/<name>. */
function done(name, dir) {
  if (!keep) return rmSync(dir, { recursive: true, force: true })
  mkdirSync(keep, { recursive: true })
  renameSync(dir, join(keep, name))
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
// --built: the app as `pnpm build` leaves it (out/, package.json, electron-builder.yml), which is what
// app.asar and the package metadata are made of. Runs after every build, so a trace fails the change
// that brings it in, not the release.
const built = process.argv[2] === '--built'
const tree = process.argv[2] === '--tree' ? process.argv[3] : null
if (process.argv[2] === '--tree' && !tree) {
  console.error('--tree needs the folder to search')
  process.exit(2)
}
const dist = built || tree ? null : (process.argv[2] ?? join(root, 'dist'))

// ---- What to look for ------------------------------------------------------------------------

const git = (...args) => {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' })
  return result.status === 0 ? result.stdout.trim() : ''
}
const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** Too short or too common to mean anything (a CI user called "build", the app's own name). */
const IGNORED = new Set(['root', 'user', 'users', 'build', 'builder', 'runner', 'home', 'localhost', 'babidiboo', 'git', 'main'])
const usable = (value) => typeof value === 'string' && value.length >= 4 && !IGNORED.has(value.toLowerCase())

/** Literal strings that identify this machine or its owner; searched everywhere. */
const machine = new Map()
const addMachine = (label, value) => {
  if (usable(value)) machine.set(value.toLowerCase(), label)
}
/** Name parts, searched as whole words in babidiboo's own files only (common first names are everywhere else). */
const words = new Map()
const addWord = (label, value) => {
  if (usable(value) && /^[\p{L}\d]+$/u.test(value)) words.set(value.toLowerCase(), label)
}

for (const name of [userInfo().username, process.env.USER, process.env.LOGNAME, process.env.SUDO_USER, process.env.USERNAME]) addMachine('user name', name)
for (const name of [hostname(), process.env.HOSTNAME, process.env.COMPUTERNAME]) {
  addMachine('host name', name)
  addMachine('host name', name?.split('.')[0])
}
for (const dir of [homedir(), process.env.HOME]) addMachine('home folder', dir)
for (const scope of [[], ['--global']]) {
  const name = git('config', ...scope, 'user.name')
  addMachine('git user.name', name)
  for (const part of name.split(/[\s-]+/)) addWord('part of git user.name', part)
  addMachine('git user.email', git('config', ...scope, 'user.email'))
}
for (const line of git('remote', '-v').split('\n').filter(Boolean)) {
  const url = line.split(/\s+/)[1] ?? ''
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[:/](.+?)(?:\.git)?$/i.exec(url)
  if (!match) continue
  const [, host, path] = match
  addMachine('git remote host', host)
  for (const part of host.split('.')) addWord('part of the git remote host', part)
  for (const segment of path.split('/').slice(0, -1)) {
    addMachine('git remote owner', segment)
    for (const part of segment.split(/[_.-]/)) addWord('part of the git remote owner', part)
  }
}
for (const extra of (process.env.TRACE_EXTRA ?? '').split(',').map((s) => s.trim())) addMachine('TRACE_EXTRA', extra)

/**
 * The identity list: everything that ties a build to its maker, from every machine and account, kept
 * outside the repository (it would itself be a trace). One entry per line, `#` starts a comment;
 * `word: <x>` is searched as a whole word in babidiboo's own files only (a first name), anything
 * else as a literal everywhere. TRACE_IDENTITY_FILE points elsewhere; TRACE_REQUIRE_IDENTITY=1
 * (set by scripts/release/publish.mjs) fails when the list is missing or empty.
 */
const identityFile = process.env.TRACE_IDENTITY_FILE || join(homedir(), '.config/babidiboo-release/identity.txt')
let identityEntries = 0
if (existsSync(identityFile)) {
  for (const raw of readFileSync(identityFile, 'utf8').split('\n')) {
    const line = raw.replace(/#.*/, '').trim()
    if (!line) continue
    identityEntries++
    const word = /^word:\s*(.+)$/i.exec(line)
    if (word) addWord('identity list (word)', word[1].trim())
    else addMachine('identity list', line)
  }
}
if (process.env.TRACE_REQUIRE_IDENTITY === '1' && !identityEntries) {
  console.error(`No identity list at ${identityFile}: a release is only checked against the full list (see scripts/release/README.md).`)
  process.exit(1)
}

// The commit the packages were built from: HEAD, or TRACE_COMMIT when checking them from another checkout.
const head = process.env.TRACE_COMMIT || git('rev-parse', 'HEAD')

/** Generic patterns, searched in babidiboo's own files: [what, regex, paths it does not apply to]. */
const GENERIC = [
  // Placeholder names ("C:\Users\me" in a comment) are not anyone's folder.
  ['home folder path', /(?:\/home\/|\/Users\/|[A-Za-z]:\\{1,2}Users\\{1,2})(?!(?:me|you|user|username|name|someone|example)\b)[A-Za-z0-9._-]{2,}/g],
  // Spelled in pieces so this file passes its own --tree search.
  ['git host', new RegExp(['gi' + 'tea', 'gi' + 'tssh', 'git@[\\w.-]+:', 'ssh://git' + '@'].join('|'), 'gi')],
  // .invalid (RFC 2606) can never be a real address: the packages' neutral maintainer uses it. The
  // helpers in resources/bin (Resources/bin in a Mac app) statically link upstream libraries
  // (OpenSSL, FFmpeg, Tor) whose own contact addresses are compiled in; this machine's traces are
  // still searched there. The dmg's .background.tiff names its retina layer "dmg-background" + "@2x.png".
  // example.org/com/net (RFC 2606) neither: tests write "https://user:pw@builds.example.org".
  ['mail address', /[A-Za-z0-9._%+-]+@(?![A-Za-z0-9.-]*\.invalid\b)(?!(?:[A-Za-z0-9-]+\.)*example\.(?:org|com|net)\b)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g, /\/resources\/bin\/|\/\.background\.tiff$/i],
  ['time zone', /\b(?:Africa|America|Antarctica|Asia|Atlantic|Australia|Europe|Indian|Pacific)\/[A-Z][A-Za-z_]+/g]
]
// Not after a plain build: seven hex digits turn up by chance in a megabyte of minified code.
if (head && !built && !tree) GENERIC.push(['commit being built', new RegExp(`\\b${head.slice(0, 7)}`, 'g')])
// Public onions of other people's sites may be named: the Tor Project's own (onion.torproject.org,
// which tests use) and Z-Library's published one (the books source). Any other onion is a trace.
const PUBLIC_ONIONS = ['2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid', 'bookszlibb74ugqojhzhg2a63w5i2atv5bqarulgczawnbmsb6s6qead']
if (tree) {
  GENERIC.push(['onion address', new RegExp(`\\b(?!(?:${PUBLIC_ONIONS.join('|')})\\.)[a-z2-7]{56}\\.oni` + 'on\\b', 'gi')], ['Cloudflare Workers address', new RegExp('workers\\.d' + 'ev\\b', 'gi')])
}

// No letter or digit right before or after: "jdoe" is a trace, "jdoes" or "Xjdoe" is not.
const machineRegex = machine.size ? new RegExp(`(?<![A-Za-z0-9])(?:${[...machine.keys()].map(escape).join('|')})(?![A-Za-z0-9])`, 'gi') : null
const wordRegex = words.size ? new RegExp(`(?<![\\p{L}\\d])(?:${[...words.keys()].map(escape).join('|')})(?![\\p{L}\\d])`, 'giu') : null

// ---- Searching ---------------------------------------------------------------------------------

const findings = []
let scanned = 0

function report(where, what, text, index, length) {
  const from = Math.max(0, index - 30)
  const context = text.slice(from, index + length + 30).replace(/[^\x20-\x7e]/g, '·')
  findings.push(`${where}\n    ${what}: …${context}…`)
}

/** Searches one file's bytes. `own` = made by babidiboo (generic patterns apply too). */
function scan(where, bytes, own) {
  scanned++
  const text = bytes.toString('latin1')
  const seen = new Set()
  const hit = (what, match, source = text) => {
    const key = `${what}\0${match[0].toLowerCase()}`
    if (seen.has(key)) return
    seen.add(key)
    report(where, what, source, match.index, match[0].length)
  }
  if (machineRegex) for (const match of text.matchAll(machineRegex)) hit(machine.get(match[0].toLowerCase()), match)
  // Windows binaries keep many strings (version info, resources) in UTF-16: search those too, at both alignments.
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) {
    for (const shift of [0, 1]) {
      const wide = bytes.subarray(shift, bytes.length - ((bytes.length - shift) % 2)).toString('utf16le')
      if (machineRegex) for (const match of wide.matchAll(machineRegex)) hit(`${machine.get(match[0].toLowerCase())} (UTF-16)`, match, wide)
      if (own) for (const match of wide.matchAll(GENERIC[0][1])) hit(`${GENERIC[0][0]} (UTF-16)`, match, wide)
    }
    if (own) checkPeTime(where, bytes)
  }
  if (!own) return
  if (wordRegex) {
    // Name parts may be written with accents: search the UTF-8 text for those. In a compiled program
    // (PE, ELF, Mach-O) a name is written as text writes it (doe, Doe, DOE); a mixed case like
    // "dOE" there is three bytes of an address or a number that happen to spell it.
    const compiled = isCompiled(bytes)
    const utf8 = bytes.toString('utf8')
    for (const match of utf8.matchAll(wordRegex)) if (!seen.has(`w\0${match[0].toLowerCase()}`)) {
      if (compiled && !writtenAsText(match[0])) continue
      seen.add(`w\0${match[0].toLowerCase()}`)
      report(where, words.get(match[0].toLowerCase()), utf8, match.index, match[0].length)
    }
  }
  for (const [what, regex, skip] of GENERIC) if (!skip?.test(where)) for (const match of text.matchAll(regex)) hit(what, match)
  if (where.endsWith('.map')) checkSourceMap(where, bytes)
}

/** A Windows (MZ), Linux (ELF) or macOS (Mach-O, fat) executable or library. */
function isCompiled(bytes) {
  if (bytes.length < 4) return false
  if (bytes[0] === 0x4d && bytes[1] === 0x5a) return true
  const magic = bytes.readUInt32BE(0)
  return magic === 0x7f454c46 || [0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe, 0xcafebabe].includes(magic)
}

/** All lower case, all upper case, or one capital then lower case. */
const writtenAsText = (word) => word === word.toLowerCase() || word === word.toUpperCase() || word === word[0].toUpperCase() + word.slice(1).toLowerCase()

function checkSourceMap(where, bytes) {
  let map
  try {
    map = JSON.parse(bytes.toString('utf8'))
  } catch {
    return
  }
  for (const source of [map.sourceRoot, ...(map.sources ?? [])].filter(Boolean)) {
    if (/^(?:file:\/\/|\/|[A-Za-z]:[\\/]|\\\\)/.test(source)) findings.push(`${where}\n    source map with an absolute path: ${source}`)
  }
}

/**
 * A PE header (Windows .exe/.dll) holds a link time (TimeDateStamp). Prebuilt stubs carry the date
 * their makers built them, which is older than the commit; anything later is the moment of this build.
 */
function checkPeTime(where, bytes) {
  if (bytes.length < 0x40) return
  const pe = bytes.readUInt32LE(0x3c)
  if (pe + 12 > bytes.length || bytes.readUInt32BE(pe) !== 0x50450000) return
  const time = bytes.readUInt32LE(pe + 8)
  if (commitTime && time > commitTime) findings.push(`${where}\n    PE link time: ${time} (${new Date(time * 1000).toISOString()}), after the commit (${commitTime})`)
}

// ---- Which files are third-party ---------------------------------------------------------------

// The app folder (the one holding resources/app.asar) is Electron's own runtime with babidiboo in
// resources/: its executable, libraries, .pak files and LICENSES.chromium.html are Electron's. The
// AppImage puts its launcher (AppRun) and desktop entry in that same folder, and the Windows installer
// its uninstaller; those are babidiboo's. On macOS the app folder is <name>.app/Contents, holding
// Resources/app.asar: Info.plist, the icon and Resources/bin are babidiboo's, the frameworks and the
// .lproj folders Electron's. resources/tmdb-titles.json is TMDB's film and show titles, not babidiboo's
// text: third-party, so the word list is not read in it (machine names still are, as in every file).
// Same for yt-dlp in bin/: its makers' own program, shipped as they publish it.
const OWN_IN_APP_FOLDER = /^(?:resources\/(?!tmdb-titles\.json$|bin\/yt-dlp-)|AppRun$|[^/]+\.desktop$|Uninstall [^/]+\.exe$|Info\.plist$|Resources\/(?:app\.asar|bin\/(?!yt-dlp-)|[^/]+\.icns$))/

/** The folder holding resources/app.asar (Resources/ on macOS) for a file inside an unpacked app, else null. */
function appFolder(path) {
  let dir = dirname(path)
  while (dir !== dirname(dir)) {
    if (existsSync(join(dir, 'resources', 'app.asar')) || existsSync(join(dir, 'Resources', 'app.asar'))) return dir
    dir = dirname(dir)
  }
  return null
}

// In a source tree: vendored crates (their authors' addresses), the lockfile (package authors'),
// recorded answers of outside services (test/fixtures: artists and albums of every name),
// TMDB's titles (films named after people) and images (compressed bytes that spell anything).
const THIRD_PARTY_IN_TREE = /^(?:helpers\/torrent\/vendor\/|pnpm-lock\.yaml$|resources\/tmdb-titles\.json$|test\/fixtures\/)|\.(?:png|gif|jpe?g|ico|icns|webp)$/i

function isOwn(path) {
  if (tree) return !THIRD_PARTY_IN_TREE.test(relative(tree, path).split(sep).join('/'))
  const app = appFolder(path)
  if (!app) return true
  return OWN_IN_APP_FOLDER.test(relative(app, path).split(sep).join('/'))
}

// ---- Opening the packages ----------------------------------------------------------------------

/** app.asar: a pickled JSON header, then the files back to back. Unpacked files sit next to it on disk. */
function scanAsar(where, file) {
  const bytes = readFileSync(file)
  const headerSize = bytes.readUInt32LE(4)
  const jsonSize = bytes.readUInt32LE(12)
  const header = JSON.parse(bytes.toString('utf8', 16, 16 + jsonSize))
  const base = 8 + headerSize
  scan(`${where} (header)`, bytes.subarray(0, base), true)
  const walk = (node, path) => {
    for (const [name, entry] of Object.entries(node.files ?? {})) {
      const inner = path ? `${path}/${name}` : name
      if (entry.files) walk(entry, inner)
      else if (!entry.unpacked && !entry.link && entry.size > 0) {
        const start = base + Number(entry.offset)
        if (keep) {
          const out = join(`${file}.d`, ...inner.split('/'))
          mkdirSync(dirname(out), { recursive: true })
          writeFileSync(out, bytes.subarray(start, start + entry.size))
        }
        scan(`${where}/${inner}`, bytes.subarray(start, start + entry.size), !/(^|\/)node_modules\//.test(inner))
      }
    }
  }
  walk(header, '')
}

// macOS extended attributes a dmg keeps (7-Zip opens them as "<file>:<attribute>") that point at the
// Mac that wrote a file: provenance and quarantine tie it to a record kept there, macl to its users,
// metadata to where it came from. Code signatures (com.apple.cs.*) and Finder's own are fine.
const MAC_ATTRIBUTE = /:(com\.apple\.(?:provenance|quarantine|macl|lastuseddate[#\w]*|metadata:[\w:-]+))$/

function scanTree(label, dir) {
  const attributes = new Map()
  const walk = (current) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const path = join(current, entry.name)
      const where = `${label}/${relative(dir, path).split(sep).join('/')}`
      const attribute = MAC_ATTRIBUTE.exec(entry.name)?.[1]
      if (attribute) attributes.set(attribute, (attributes.get(attribute) ?? 0) + 1)
      if (entry.isDirectory()) walk(path)
      else if (!entry.isFile()) continue
      else if (entry.name === 'app.asar') scanAsar(where, path)
      else if (entry.name.endsWith('.gz') || entry.name === '.MTREE') scan(where, gunzipSync(readFileSync(path)), true)
      else scan(where, readFileSync(path), isOwn(path) && !/(^|\/)app\.asar\.unpacked\/node_modules\//.test(where))
    }
  }
  walk(dir)
  for (const [attribute, files] of attributes) {
    findings.push(`${label}\n    macOS attribute ${attribute} on ${files} file(s): it points at the Mac that wrote them (remove it before packaging)`)
  }
}

function bsdtar(args, cwd) {
  const result = spawnSync('bsdtar', args, { cwd, encoding: 'utf8' })
  if (result.error) throw new Error(`Could not run bsdtar (${result.error.message}). Install libarchive's bsdtar.`)
  if (result.status !== 0) throw new Error(`bsdtar ${args.join(' ')} failed: ${result.stderr}`)
}

/**
 * Archive entries keep the owner and group they had on the machine that packed them; unpacking drops
 * them, so they are read from the listing. Numbers say nothing (0, 501 on a Mac); a name must be one
 * every system has.
 */
const NEUTRAL_OWNERS = new Set(['root', 'wheel', 'staff', 'admin', 'nobody', 'nogroup'])
function checkOwners(where, file) {
  const result = spawnSync('bsdtar', ['-tvf', file], { encoding: 'utf8', maxBuffer: 1 << 30, env: { ...process.env, LC_ALL: 'C' } })
  if (result.status !== 0) throw new Error(`bsdtar -tvf ${file} failed: ${result.stderr}`)
  const odd = new Set()
  for (const line of result.stdout.split('\n')) {
    const [, , owner, group] = line.split(/\s+/)
    for (const id of [owner, group]) if (id && !/^\d+$/.test(id) && !NEUTRAL_OWNERS.has(id)) odd.add(id)
  }
  for (const id of odd) findings.push(`${where}\n    file owner: entries belong to "${id}" (pack as root or with numeric owners)`)
}

/** 7-Zip opens NSIS installers and dmg images (p7zip's `7z`, or `7zz` from 7-Zip itself). */
function sevenZip(file, into) {
  for (const program of ['7z', '7zz']) {
    const result = spawnSync(program, ['x', '-y', `-o${into}`, file], { encoding: 'utf8' })
    if (result.error?.code === 'ENOENT') continue
    // A dmg also holds partition-map entries 7-Zip cannot open; it reports those as warnings (exit 1).
    if (result.status !== 0 && result.status !== 1) throw new Error(`${program} x ${file} failed: ${result.stderr}`)
    return
  }
  throw new Error('Could not run 7z or 7zz: install 7-Zip (p7zip) to check setup.exe and dmg files.')
}

/**
 * The rpm lead, signature and header are plain bytes before the compressed payload: package metadata
 * (packager, vendor, build host, url). Returns where they end and the header's BUILDTIME (tag 1006).
 */
function rpmHeader(bytes) {
  let offset = 96
  let buildTime = null
  for (let i = 0; i < 2; i++) {
    if (bytes.readUInt32BE(offset) !== 0x8eade801) throw new Error('not an rpm header')
    const count = bytes.readUInt32BE(offset + 8)
    const size = bytes.readUInt32BE(offset + 12)
    const store = offset + 16 + count * 16
    if (i === 1) {
      for (let entry = offset + 16; entry < store; entry += 16) {
        if (bytes.readUInt32BE(entry) === 1006) buildTime = bytes.readUInt32BE(store + bytes.readUInt32BE(entry + 8))
      }
    }
    offset = store + size
    if (i === 0) offset = Math.ceil(offset / 8) * 8
  }
  return { end: offset, buildTime }
}

/**
 * A zip entry's DOS date is in the zipping machine's local time; its "UT" extra field (0x5455) holds
 * the same moment in UTC. Any gap between the two is that machine's time zone.
 */
function checkZipTimes(name, bytes) {
  const eocd = bytes.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
  if (eocd < 0) throw new Error(`${name}: no zip directory`)
  let count = bytes.readUInt16LE(eocd + 10)
  let offset = bytes.readUInt32LE(eocd + 16)
  if (offset === 0xffffffff && bytes.readUInt32LE(eocd - 20) === 0x07064b50) {
    const zip64 = Number(bytes.readBigUInt64LE(eocd - 12))
    count = Number(bytes.readBigUInt64LE(zip64 + 32))
    offset = Number(bytes.readBigUInt64LE(zip64 + 48))
  }
  const gaps = new Map()
  for (let i = 0; i < count && bytes.readUInt32LE(offset) === 0x02014b50; i++) {
    const time = bytes.readUInt16LE(offset + 12)
    const date = bytes.readUInt16LE(offset + 14)
    const nameLength = bytes.readUInt16LE(offset + 28)
    const extraLength = bytes.readUInt16LE(offset + 30)
    const commentLength = bytes.readUInt16LE(offset + 32)
    const local = Date.UTC(1980 + (date >> 9), ((date >> 5) & 15) - 1, date & 31, time >> 11, (time >> 5) & 63, (time & 31) * 2) / 1000
    for (let at = offset + 46 + nameLength, end = at + extraLength; at + 4 <= end; at += 4 + bytes.readUInt16LE(at + 2)) {
      if (bytes.readUInt16LE(at) !== 0x5455 || bytes.readUInt16LE(at + 2) < 5 || !(bytes[at + 4] & 1)) continue
      const gap = Math.round((local - bytes.readUInt32LE(at + 5)) / 900) * 900
      if (gap) gaps.set(gap, (gaps.get(gap) ?? 0) + 1)
    }
    offset += 46 + nameLength + extraLength + commentLength
  }
  for (const [gap, entries] of gaps) {
    findings.push(`${name}\n    time zone: ${entries} entries carry local times ${gap > 0 ? '+' : '-'}${Math.abs(gap) / 3600}h from UTC (zip with TZ=UTC)`)
  }
}

// The packages carry the commit date (scripts/dist.mjs sets SOURCE_DATE_EPOCH), never the moment of the build.
const commitTime = Number(process.env.SOURCE_DATE_EPOCH || git('log', '-1', '--format=%ct')) || null

function unpack(file, work) {
  const name = basename(file)
  const into = join(work, name)
  if (name.endsWith('.AppImage')) {
    chmodSync(file, 0o755)
    const result = spawnSync(file, ['--appimage-extract'], { cwd: work, stdio: 'ignore', env: { ...process.env, APPIMAGE_EXTRACT_AND_RUN: '' } })
    if (result.status !== 0) throw new Error(`${name} --appimage-extract failed`)
    scanTree(name, join(work, 'squashfs-root'))
    done(name, join(work, 'squashfs-root'))
    return
  }
  spawnSync('mkdir', ['-p', into])
  if (name.endsWith('.deb')) {
    bsdtar(['-xf', file, '-C', into])
    for (const member of readdirSync(into).filter((m) => m.includes('.tar'))) {
      const part = join(into, `${member}.d`)
      spawnSync('mkdir', ['-p', part])
      checkOwners(`${name}/${member}`, join(into, member))
      bsdtar(['-xf', join(into, member), '-C', part])
      rmSync(join(into, member))
    }
  } else if (name.endsWith('.exe') || name.endsWith('.dmg')) {
    // The installer itself (NSIS stub, its header and script) and the image are searched as they are,
    // then opened: the setup.exe holds the app in $PLUGINSDIR/app-64.7z. Both are mostly compressed
    // bytes, where the generic patterns only match noise: as they are, only this machine's names and
    // the installer's PE build time are checked; the generic patterns run on what they hold.
    const bytes = readFileSync(file)
    scan(`${name} (as is)`, bytes, false)
    if (name.endsWith('.exe')) checkPeTime(`${name} (as is)`, bytes)
    sevenZip(file, into)
    const plugins = join(into, '$PLUGINSDIR')
    for (const inner of existsSync(plugins) ? readdirSync(plugins, { withFileTypes: true }) : []) {
      if (!inner.isFile() || !inner.name.endsWith('.7z')) continue
      sevenZip(join(plugins, inner.name), join(into, `${inner.name}.d`))
      rmSync(join(plugins, inner.name))
    }
  } else {
    if (name.endsWith('.rpm')) {
      const bytes = readFileSync(file)
      const { end, buildTime } = rpmHeader(bytes)
      scan(`${name} (header)`, bytes.subarray(0, end), true)
      if (commitTime && buildTime !== commitTime) {
        findings.push(`${name} (header)\n    build time: ${buildTime} (${new Date(buildTime * 1000).toISOString()}), the commit is ${commitTime}`)
      }
    }
    if (name.endsWith('.zip')) checkZipTimes(name, readFileSync(file))
    checkOwners(name, file)
    bsdtar(['-xf', file, '-C', into])
  }
  scanTree(name, into)
  done(name, into)
}

// ---- Run ---------------------------------------------------------------------------------------

const lookingFor = () =>
  console.log(`Looking for: ${[...new Set(machine.values())].join(', ') || 'no machine traces found to look for'}; ${words.size} name part(s); ${GENERIC.map(([what]) => what).join(', ')}; ${identityEntries ? `${identityEntries} entries of ${identityFile}` : 'no identity list'}.`)

function finish(what) {
  if (findings.length) {
    console.error(`\n${findings.length} trace(s) in ${what}:\n`)
    for (const finding of findings) console.error(`  ${finding}`)
    process.exit(1)
  }
  console.log(`No traces in ${what}, ${scanned} files searched.`)
}

if (tree) {
  if (!existsSync(tree)) {
    console.error(`${tree} does not exist.`)
    process.exit(2)
  }
  lookingFor()
  scanTree('tree', tree)
  finish(`the tree at ${tree}`)
} else if (built) {
  const out = join(root, 'out')
  if (!existsSync(out)) {
    console.error(`${out} does not exist: run pnpm build first.`)
    process.exit(2)
  }
  scanTree('out', out)
  for (const name of ['package.json', 'electron-builder.yml']) scan(name, readFileSync(join(root, name)), true)
  finish('the built app')
} else {
  if (!existsSync(dist)) {
    console.error(`${dist} does not exist: build the Linux packages first (pnpm dist:linux).`)
    process.exit(2)
  }
  const artifacts = readdirSync(dist)
    .filter((name) => /\.(AppImage|deb|rpm|pacman|exe|zip|dmg)$/.test(name) || /^latest.*\.yml$/.test(name))
    .map((name) => join(dist, name))
    .filter((path) => statSync(path).isFile())
  if (!artifacts.some((path) => !path.endsWith('.yml'))) {
    console.error(`No package in ${dist}: build them first (pnpm dist:linux, dist:win or dist:mac).`)
    process.exit(2)
  }
  lookingFor()
  const work = mkdtempSync(join(tmpdir(), 'babidiboo-traces-'))
  try {
    for (const file of artifacts) {
      const before = scanned
      if (file.endsWith('.yml')) scan(basename(file), readFileSync(file), true)
      else unpack(file, work)
      console.log(`  ${basename(file)}: ${scanned - before} files`)
    }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
  finish(`${artifacts.length} artifact(s)`)
}
