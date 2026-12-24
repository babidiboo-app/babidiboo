// Builds the ffmpeg the app ships (SPEC: the audio parts, what it takes to keep only some of a
// video's tracks without re-encoding it, and the check and re-encode of copies with broken
// timestamps) and puts it where the app looks for it: resources/bin/ffmpeg-<platform>-<arch>[.exe].
//   pnpm build:ffmpeg
// Builds for the system it runs on (run it once per platform). Needs a C compiler, make, tar with
// xz and bzip2 support, and a POSIX shell: on Windows use an MSYS2 MINGW64 shell (see README).
//
// Licence: x264 is GPL, so the ffmpeg this builds (--enable-gpl) is GPL 2+ as a whole. Its complete
// source is exactly the official tarballs below, which this script downloads and checks, plus this
// script; `--sources <dir>` writes them out, and every release publishes them as one archive next to
// the installers on the download page (the written offer the app points to).
// Sources are downloaded once into build/ffmpeg/dl and checked against the hashes below:
//   FFmpeg  https://ffmpeg.org/releases/                      (LGPL 2.1+, GPL 2+ once --enable-gpl)
//   x264    https://code.videolan.org/videolan/x264 (stable)  (GPL 2+; the H.264 encoder of the re-encode)
//   LAME    https://sourceforge.net/projects/lame/            (LGPL; the only MP3 encoder FFmpeg can use)
//   zlib    https://zlib.net/                                 (zlib licence; FFmpeg's PNG decoder needs it, for PNG covers)
// and two build tools, built for this machine and not shipped: pkgconf (FFmpeg's configure finds x264
// only through pkg-config) and, for x64 targets, NASM (the x86 assembly of x264 and FFmpeg), so every
// build host, a bare Mac included, builds with the same versions.
// Only these parts are compiled in: reading flac, wav, aiff, mp3, aac/alac (mp4/m4a), ogg (opus, vorbis),
// matroska/webm, ape and wavpack; writing mp3 (LAME), m4a (aac), flac, wav, ogg, opus; stream copy
// with a picture attached as the cover; jpeg and png pictures; the `sine` test source. For video
// files: reading and writing matroska/webm, mp4/mov and avi in stream copy (SPEC "Keeping only some
// languages"), with the parsers and bitstream filters copying needs; the framecrc muxer that lists the
// packet timestamps of a stream copy; and the re-encode of a picture with broken timestamps (SPEC
// "Copies with broken timestamps"): the decoders of common video (no AV1: FFmpeg's own AV1 decoder
// needs a hardware decoder), swscale to 8-bit 4:2:0, and x264.
// No network, no external libraries beyond x264, LAME and zlib.
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, createReadStream, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { get } from 'node:https'
import { cpus } from 'node:os'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dropCompilerNote } from './compiler-note.mjs'

/**
 * config.h compiles the configure arguments (--prefix, -I, -L: absolute paths of the build machine)
 * and the data directory into the binary, where `ffmpeg -buildconf` and strings show them. Point
 * them at a neutral /build before compiling. (Windows paths may be written with doubled backslashes.)
 */
function scrubBuildPaths(ffmpegDir) {
  const file = join(ffmpegDir, 'config.h')
  let text = readFileSync(file, 'utf8')
  for (const form of new Set([work, work.replaceAll('\\', '/'), work.replaceAll('\\', '\\\\')])) text = text.replaceAll(form, '/build')
  writeFileSync(file, text)
}

const FFMPEG = {
  version: '9.1',
  url: 'https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz',
  sha256: '1a4d394ae63d190a526cd052eb4415c156b5c5e2df37efab41a7de0b8fde2433'
}
const ZLIB = {
  version: '1.4',
  url: 'https://zlib.net/fossils/zlib-1.4.tar.gz',
  sha256: '02dd159783677a749c04adbdd02b55b8a2bcc7e054f51b76b549199a916ad584'
}
const LAME = {
  version: '4.1',
  url: 'https://downloads.sourceforge.net/project/lame/lame/4.1/lame-4.1.tar.gz',
  sha256: '9e429838b6f7d222c1c8b13aba22adf51a3dbb5e85ef835a1a9dc3d17967bb11'
}
// x264 publishes no release tarballs: the head of its stable branch, as code.videolan.org archives it.
const X264 = {
  commit: 'b35605ace3ddf7c1a5d67a2eb553f034aef41d55',
  url: 'https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.bz2',
  sha256: '6eeb82934e69fd51e043bd8c5b0d152839638d1ce7aa4eea65a3fedcf83ff224'
}
const PKGCONF = {
  version: '3.0.11',
  url: 'https://distfiles.ariadne.space/pkgconf/pkgconf-3.0.11.tar.xz',
  sha256: 'd0cd841bc8e55b9da888106c00dc256d05b7d1d8e5a46f4be4eb4c5125bd2dc4'
}
const NASM = {
  version: '3.02',
  url: 'https://www.nasm.us/pub/nasm/releasebuilds/3.02/nasm-3.02.tar.xz',
  sha256: '87336eba53b4acfe917424ab5d500d2b0054d9f5148d35c2273ccf2cfb712f0d'
}

const list = (values) => values.join(',')

/** What gets compiled in, by FFmpeg component. Everything else stays off (--disable-everything). */
export const COMPONENTS = {
  protocols: ['file', 'pipe'],
  demuxers: [
    'flac', 'mp3', 'mov', 'ogg', 'wav', 'aiff', 'aac', 'matroska', 'ape', 'wv', 'ffmetadata',
    'image2', 'image_jpeg_pipe', 'image_png_pipe', 'avi'
  ],
  muxers: [
    'mp3', 'ipod', 'mp4', 'flac', 'wav', 'ogg', 'opus', 'ffmetadata', 'null', 'matroska', 'webm', 'mov', 'avi', 'framecrc'
  ],
  decoders: [
    'flac', 'alac', 'aac', 'aac_latm', 'mp3', 'mp3float', 'opus', 'vorbis', 'ape', 'wavpack',
    'pcm_s16le', 'pcm_s24le', 'pcm_s32le', 'pcm_f32le', 'pcm_s16be', 'pcm_s24be', 'pcm_s32be', 'pcm_u8', 'mjpeg', 'png',
    'hevc', 'h264', 'mpeg4', 'mpeg2video', 'vp9', 'vc1', 'msmpeg4v3'
  ],
  // The video, audio and subtitle parsers: a stream copy out of matroska, mp4 or avi needs them to split and time packets.
  parsers: [
    'aac', 'aac_latm', 'flac', 'mpegaudio', 'opus', 'vorbis', 'mjpeg', 'png',
    'h264', 'hevc', 'av1', 'vp8', 'vp9', 'mpeg4video', 'mpegvideo', 'vc1', 'ac3', 'dca', 'mlp', 'dvdsub', 'dvbsub'
  ],
  bsfs: ['aac_adtstoasc', 'null', 'vp9_superframe', 'extract_extradata'],
  encoders: ['libmp3lame', 'aac', 'flac', 'pcm_s16le', 'mjpeg', 'png', 'libx264'],
  // buffer, buffersink, null, format and scale: the video graph of the re-encode (-pix_fmt yuv420p).
  filters: [
    'aresample', 'aformat', 'anull', 'anullsrc', 'atrim', 'volume', 'sine', 'abuffer', 'abuffersink',
    'buffer', 'buffersink', 'null', 'format', 'scale'
  ],
  indevs: ['lavfi']
}

/** The `./configure` arguments (everything but --prefix and the include/library paths). */
export function configureArgs() {
  const c = COMPONENTS
  return [
    '--disable-everything',
    '--disable-autodetect',
    '--disable-doc',
    '--disable-debug',
    '--disable-network',
    '--disable-ffplay',
    '--disable-ffprobe',
    '--enable-ffmpeg',
    '--enable-avdevice',
    '--enable-swscale',
    '--enable-small',
    `--enable-protocol=${list(c.protocols)}`,
    `--enable-demuxer=${list(c.demuxers)}`,
    `--enable-muxer=${list(c.muxers)}`,
    `--enable-decoder=${list(c.decoders)}`,
    `--enable-encoder=${list(c.encoders)}`,
    `--enable-parser=${list(c.parsers)}`,
    `--enable-bsf=${list(c.bsfs)}`,
    `--enable-filter=${list(c.filters)}`,
    `--enable-indev=${list(c.indevs)}`,
    '--enable-gpl',
    '--enable-libx264',
    '--enable-libmp3lame',
    '--enable-zlib'
  ]
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const work = join(root, 'build', 'ffmpeg')
const dl = join(work, 'dl')
const prefix = join(work, 'prefix')
const jobs = String(Math.max(1, cpus().length))

function run(cmd, args, cwd, env = {}) {
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } })
  if (result.error) fail(`Could not run ${cmd} (${result.error.message}). See the requirements in the README (Releasing).`)
  if (result.status !== 0) fail(`${cmd} ${args[0] ?? ''} failed (exit ${result.status}).`)
}

function fail(message) {
  console.error(message)
  process.exit(1)
}

function sha256(path) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    createReadStream(path)
      .on('data', (chunk) => hash.update(chunk))
      .on('error', reject)
      .on('end', () => resolve(hash.digest('hex')))
  })
}

/**
 * GET with only a user-agent, following redirects. Not fetch(): it always sends `Sec-Fetch-Mode: cors`,
 * which code.videolan.org answers with 406 (seen 2026-12-13), so x264's archive could not be fetched.
 */
function download(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    get(url, { headers: { 'user-agent': 'babidiboo-build' } }, (response) => {
      const { statusCode, headers } = response
      if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
        response.resume()
        resolve(download(new URL(headers.location, url).href, redirects - 1))
        return
      }
      if (statusCode !== 200) {
        response.resume()
        reject(new Error(`Download failed: ${url} answered ${statusCode}`))
        return
      }
      const chunks = []
      response.on('data', (chunk) => chunks.push(chunk)).on('end', () => resolve(Buffer.concat(chunks))).on('error', reject)
    }).on('error', reject)
  })
}

async function fetchSource(source) {
  const file = join(dl, source.url.slice(source.url.lastIndexOf('/') + 1))
  if (!existsSync(file) || (await sha256(file)) !== source.sha256) {
    console.log(`Downloading ${source.url}`)
    writeFileSync(file, await download(source.url).catch((error) => fail(error.message)))
  }
  const actual = await sha256(file)
  if (actual !== source.sha256) fail(`${file} does not match its pinned hash (got ${actual}). Delete it and run again, or update the hash on purpose.`)
  return file
}

function unpack(archive, intoDir, name) {
  const dir = join(intoDir, name)
  rmSync(dir, { recursive: true, force: true })
  run('tar', ['-xf', archive, '-C', intoDir], intoDir)
  return dir
}

/**
 * Cross builds: `pnpm build:ffmpeg --target win32-x64` (on Linux, needs the x86_64-w64-mingw32 GCC) and
 * `--target darwin-x64` (on an Apple silicon Mac, with Apple's clang). Without --target: this machine.
 * Returns the C compiler, LAME's --host and x264's and FFmpeg's cross arguments for the target.
 */
function crossSetup(platform, arch) {
  if (platform === process.platform && arch === process.arch) return null
  if (platform === 'win32' && arch === 'x64' && process.platform === 'linux') {
    // -fno-ident: no "GCC: (GNU) <version>" note in the objects; no timestamp in the PE header.
    return {
      cc: 'x86_64-w64-mingw32-gcc',
      cflags: '-fno-ident',
      ldflags: '-static -Wl,--no-insert-timestamp',
      host: 'x86_64-w64-mingw32',
      x264: ['--host=x86_64-w64-mingw32', '--cross-prefix=x86_64-w64-mingw32-'],
      ffmpeg: ['--enable-cross-compile', '--cross-prefix=x86_64-w64-mingw32-', '--target-os=mingw32', '--arch=x86_64']
    }
  }
  if (platform === 'darwin' && arch === 'x64' && process.platform === 'darwin') {
    return {
      cc: 'clang -arch x86_64',
      cflags: '-arch x86_64',
      ldflags: '-arch x86_64',
      host: 'x86_64-apple-darwin',
      x264: ['--host=x86_64-apple-darwin'],
      ffmpeg: ['--enable-cross-compile', '--target-os=darwin', '--arch=x86_64', '--cc=clang -arch x86_64']
    }
  }
  fail(`Cannot build ffmpeg for ${platform}-${arch} on ${process.platform}-${process.arch}.`)
}

/**
 * `--sources <dir>`: writes the shipped binary's complete corresponding source into <dir> (the
 * official tarballs of what is compiled in, plus this script) and builds nothing. The release
 * publishes it next to the installers (scripts/release/publish.mjs): the GPL source offer.
 */
async function writeSources(dir) {
  mkdirSync(dl, { recursive: true })
  mkdirSync(dir, { recursive: true })
  for (const source of [FFMPEG, X264, LAME, ZLIB]) {
    const file = await fetchSource(source)
    copyFileSync(file, join(dir, file.slice(dl.length + 1)))
  }
  copyFileSync(fileURLToPath(import.meta.url), join(dir, 'build-ffmpeg.mjs'))
}

async function main() {
  const sourcesFlag = process.argv.indexOf('--sources')
  if (sourcesFlag !== -1) {
    if (!process.argv[sourcesFlag + 1]) fail('--sources needs the folder to write them to')
    return writeSources(process.argv[sourcesFlag + 1])
  }
  const targetFlag = process.argv.indexOf('--target')
  const target = targetFlag === -1 ? null : process.argv[targetFlag + 1]
  if (targetFlag !== -1 && !/^(?:linux|darwin|win32)-(?:x64|arm64)$/.test(target ?? '')) fail('--target needs <platform>-<arch>, e.g. win32-x64')
  const [platform, arch] = target ? target.split('-') : [process.platform, process.arch]
  const cross = crossSetup(platform, arch)
  const crossEnv = cross ? { CC: cross.cc, CFLAGS: `-O2 ${cross.cflags}`, LDFLAGS: cross.ldflags } : {}
  const exe = platform === 'win32' ? '.exe' : ''
  mkdirSync(dl, { recursive: true })
  const ffmpegArchive = await fetchSource(FFMPEG)
  const lameArchive = await fetchSource(LAME)
  const zlibArchive = await fetchSource(ZLIB)
  const x264Archive = await fetchSource(X264)
  const pkgconfArchive = await fetchSource(PKGCONF)
  const nasmArchive = arch === 'x64' ? await fetchSource(NASM) : null

  // The build tools first, for this machine (never with the cross compiler), then put ahead on PATH.
  const tools = join(work, 'tools')
  rmSync(tools, { recursive: true, force: true })
  const pkgconfDir = unpack(pkgconfArchive, work, `pkgconf-${PKGCONF.version}`)
  run('sh', ['./configure', `--prefix=${tools}`, '--disable-shared'], pkgconfDir)
  run('make', ['-j', jobs], pkgconfDir)
  run('make', ['install'], pkgconfDir)
  if (nasmArchive) {
    const nasmDir = unpack(nasmArchive, work, `nasm-${NASM.version}`)
    run('sh', ['./configure', `--prefix=${tools}`], nasmDir)
    run('make', ['-j', jobs], nasmDir)
    run('make', ['install'], nasmDir)
  }
  process.env.PATH = `${join(tools, 'bin')}${delimiter}${process.env.PATH}`

  // The libraries next: FFmpeg links their static builds.
  rmSync(prefix, { recursive: true, force: true })
  const zlibDir = unpack(zlibArchive, work, `zlib-${ZLIB.version}`)
  // zlib's configure takes the target from CHOST (and picks the mingw makefile settings from it).
  run('sh', ['./configure', '--static', `--prefix=${prefix}`], zlibDir, cross ? { ...crossEnv, CHOST: cross.host } : {})
  run('make', ['-j', jobs, 'libz.a'], zlibDir, crossEnv)
  run('make', ['install'], zlibDir, crossEnv)

  const lameDir = unpack(lameArchive, work, `lame-${LAME.version}`)
  const lameArgs = ['--prefix=' + prefix, '--disable-shared', '--enable-static', '--disable-frontend', '--disable-decoder', '--disable-gtktest', '--disable-nasm', '--with-pic']
  // LAME's bundled config.guess (2018) predates Apple silicon: it does not know the machine.
  if (process.platform === 'darwin' && process.arch === 'arm64') lameArgs.push('--build=aarch64-apple-darwin')
  if (cross) lameArgs.push(`--host=${cross.host}`)
  run('sh', ['./configure', ...lameArgs], lameDir, crossEnv)
  run('make', ['-j', jobs], lameDir, crossEnv)
  run('make', ['install'], lameDir, crossEnv)

  // 8-bit 4:2:0 only: the re-encode writes nothing else. No CLI, no OpenCL (it would load a GPU driver).
  const x264Dir = unpack(x264Archive, work, `x264-${X264.commit}`)
  const x264Args = [`--prefix=${prefix}`, '--enable-static', '--enable-pic', '--disable-cli', '--disable-opencl', '--bit-depth=8', '--chroma-format=420', ...(cross?.x264 ?? [])]
  run('sh', ['./configure', ...x264Args], x264Dir, crossEnv)
  run('make', ['-j', jobs], x264Dir, crossEnv)
  run('make', ['install-lib-static'], x264Dir, crossEnv)

  const ffmpegDir = unpack(ffmpegArchive, work, `ffmpeg-${FFMPEG.version}`)
  const args = [
    ...configureArgs(),
    ...(cross?.ffmpeg ?? []),
    `--prefix=${prefix}`,
    `--extra-cflags=-I${join(prefix, 'include')}${cross ? ` ${cross.cflags}` : ''}`,
    `--extra-ldflags=-L${join(prefix, 'lib')}${cross ? ` ${cross.ldflags}` : ''}`,
    // Our pkgconf, reading only the .pc files of the libraries built above.
    '--pkg-config=pkgconf',
    '--pkg-config-flags=--static'
  ]
  run('sh', ['./configure', ...args], ffmpegDir, { PKG_CONFIG_LIBDIR: join(prefix, 'lib', 'pkgconfig') })
  scrubBuildPaths(ffmpegDir)
  run('make', ['-j', jobs], ffmpegDir)
  run('make', ['install'], ffmpegDir)

  const built = join(prefix, 'bin', `ffmpeg${exe}`)
  if (!existsSync(built)) fail(`The build finished but ${built} is not there.`)
  const outDir = join(root, 'resources', 'bin')
  mkdirSync(outDir, { recursive: true })
  const out = join(outDir, `ffmpeg-${platform}-${arch}${exe}`)
  copyFileSync(built, out)
  dropCompilerNote(out, platform)
  console.log(`ffmpeg ${FFMPEG.version} (x264 ${X264.commit.slice(0, 8)}, LAME ${LAME.version}) ready: ${out} (${(statSync(out).size / 1e6).toFixed(1)} MB)`)
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) await main()
