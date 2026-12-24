// Draws the app icon and writes every PNG the app and the packagers use. The sword below is the
// single source; nothing else is hand-edited.
//   node scripts/build-icon.mjs               rewrites resources/icon.png and resources/icons/<n>x<n>.png
//   node scripts/build-icon.mjs --out <dir>   same files, somewhere else (the test uses this)
//
// Look (SPEC "Quest Stone"): dark rounded tile, grey border, one teal accent, hard pixel edges, no
// glow or gradient. The art is a 9x9 grid of 40 px cells on the 512 px master; the smaller sizes
// are that master averaged down, so every size shows the same picture.
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { deflateSync } from 'node:zlib'

const BG = [38, 42, 45]
const BORDER = [125, 137, 142]
const TEAL = [111, 183, 168]

const MASTER = 512
const CELL = 40
const ORIGIN = 76 // 9 cells = 360 px, centred in the 512 px tile
const TILE_FROM = 16 // the tile spans [16, 497) on the master, a 16 px transparent margin around it
const TILE_TO = 497
const TILE_ONLY_BELOW = 128

// T = teal (blade, crossguard), G = grey (grip, pommel). Tip at the top right. The blade is the
// 2-wide staircase, the crossguard the diagonal through (3,1)..(7,5), the grip and pommel run
// down to the bottom left corner. Still reads as a sword at 16 px.
const SWORD = [
  '........T',
  '.......TT',
  '......TT.',
  '.T...TT..',
  '..T.TT...',
  '...T.....',
  '..G.T....',
  '.G...T...',
  'G........'
]

/** Sizes the app and the packagers use: tray (16, 32), taskbar and menus (24-64), hicolor and AppImage (128-512). */
export const SIZES = [16, 24, 32, 48, 64, 128, 256, 512]

/** Pixels of a rounded rectangle, tested at pixel centres. */
function roundedRect(x0, x1, radius) {
  return (px, py) => {
    if (px < x0 || px > x1 || py < x0 || py > x1) return false
    const cx = Math.min(Math.max(px, x0 + radius), x1 - radius)
    const cy = Math.min(Math.max(py, x0 + radius), x1 - radius)
    return (px - cx) ** 2 + (py - cy) ** 2 <= radius * radius
  }
}

/** The 512 px master as RGBA bytes. */
export function renderMaster() {
  const outer = roundedRect(16, 497, 72.75)
  const inner = roundedRect(28, 485, 60.5)
  const rgba = new Uint8Array(MASTER * MASTER * 4)
  for (let y = 0; y < MASTER; y++) {
    for (let x = 0; x < MASTER; x++) {
      const px = x + 0.5
      const py = y + 0.5
      if (!outer(px, py)) continue
      let colour = inner(px, py) ? BG : BORDER
      const col = Math.floor((x - ORIGIN) / CELL)
      const row = Math.floor((y - ORIGIN) / CELL)
      if (x >= ORIGIN && y >= ORIGIN && col < 9 && row < 9) {
        const cell = SWORD[row][col]
        if (cell === 'T') colour = TEAL
        else if (cell === 'G') colour = BORDER
      }
      rgba.set([...colour, 255], (y * MASTER + x) * 4)
    }
  }
  return rgba
}

/**
 * Area-average (premultiplied) resample of the master to size x size. Below TILE_ONLY_BELOW px the
 * 16 px transparent margin is dropped, so the frame's edge lands on whole pixels instead of a
 * half-transparent row (tray and taskbar icons, where every pixel counts).
 */
export function renderSize(size, master = renderMaster()) {
  if (size === MASTER) return master
  const tile = size < TILE_ONLY_BELOW
  const from = tile ? TILE_FROM : 0
  const span = tile ? TILE_TO - TILE_FROM : MASTER
  const scale = span / size
  const out = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let r = 0
      let g = 0
      let b = 0
      let a = 0
      let weight = 0
      const y0 = from + y * scale
      const x0 = from + x * scale
      for (let sy = Math.floor(y0); sy < Math.ceil(y0 + scale); sy++) {
        const wy = Math.min(sy + 1, y0 + scale) - Math.max(sy, y0)
        for (let sx = Math.floor(x0); sx < Math.ceil(x0 + scale); sx++) {
          const w = wy * (Math.min(sx + 1, x0 + scale) - Math.max(sx, x0))
          const i = (sy * MASTER + sx) * 4
          const alpha = master[i + 3] / 255
          r += master[i] * alpha * w
          g += master[i + 1] * alpha * w
          b += master[i + 2] * alpha * w
          a += alpha * w
          weight += w
        }
      }
      const o = (y * size + x) * 4
      if (a > 0) out.set([Math.round(r / a), Math.round(g / a), Math.round(b / a)], o)
      out[o + 3] = Math.round((a / weight) * 255)
    }
  }
  return out
}

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buf) {
  let c = 0xffffffff
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}
function chunk(type, data) {
  const out = Buffer.alloc(12 + data.length)
  out.writeUInt32BE(data.length, 0)
  out.write(type, 4, 'latin1')
  data.copy(out, 8)
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length)
  return out
}

/** 8-bit RGBA PNG, no interlace. */
export function encodePng(rgba, size) {
  const raw = Buffer.alloc((size * 4 + 1) * size)
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0
    Buffer.from(rgba.buffer, rgba.byteOffset + y * size * 4, size * 4).copy(raw, y * (size * 4 + 1) + 1)
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(size, 0)
  header.writeUInt32BE(size, 4)
  header.set([8, 6, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0))
  ])
}

/** { relative path: PNG bytes } for every file this script owns. */
export function buildAll() {
  const master = renderMaster()
  const files = { 'icon.png': encodePng(master, MASTER) }
  for (const size of SIZES) files[`icons/${size}x${size}.png`] = encodePng(renderSize(size, master), size)
  return files
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const outFlag = process.argv.indexOf('--out')
  const out = outFlag === -1 ? join(dirname(fileURLToPath(import.meta.url)), '..', 'resources') : process.argv[outFlag + 1]
  if (!out) {
    console.error('--out needs a directory')
    process.exit(2)
  }
  for (const [file, bytes] of Object.entries(buildAll())) {
    mkdirSync(dirname(join(out, file)), { recursive: true })
    writeFileSync(join(out, file), bytes)
    console.log(`wrote ${join(out, file)}`)
  }
}
