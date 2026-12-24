import { execFileSync } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inflateSync } from 'node:zlib'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const ROOT = join(import.meta.dirname, '..')
const RESOURCES = join(ROOT, 'resources')
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512]

/** Decodes the 8-bit RGBA, non-interlaced PNGs scripts/build-icon.mjs writes. */
function decode(png: Buffer): { size: number; rgba: Buffer } {
  const size = png.readUInt32BE(16)
  expect(png.readUInt32BE(20)).toBe(size)
  expect([...png.subarray(24, 29)]).toEqual([8, 6, 0, 0, 0])
  const data: Buffer[] = []
  for (let at = 8; at < png.length; ) {
    const length = png.readUInt32BE(at)
    if (png.toString('latin1', at + 4, at + 8) === 'IDAT') data.push(png.subarray(at + 8, at + 8 + length))
    at += 12 + length
  }
  const raw = inflateSync(Buffer.concat(data))
  const rgba = Buffer.alloc(size * size * 4)
  for (let y = 0; y < size; y++) raw.copy(rgba, y * size * 4, y * (size * 4 + 1) + 1, (y + 1) * (size * 4 + 1))
  return { size, rgba }
}

const pixel = ({ size, rgba }: { size: number; rgba: Buffer }, x: number, y: number) => [...rgba.subarray((y * size + x) * 4, (y * size + x) * 4 + 4)]

describe('app icon', () => {
  let out: string
  beforeAll(async () => {
    out = await mkdtemp(join(tmpdir(), 'babi-icon-'))
    execFileSync(process.execPath, [join(ROOT, 'scripts', 'build-icon.mjs'), '--out', out], { stdio: 'pipe' })
  })
  afterAll(() => rm(out, { recursive: true, force: true }))

  it('committed PNGs are exactly what scripts/build-icon.mjs draws (run it after editing the sword)', async () => {
    for (const file of ['icon.png', ...SIZES.map((s) => `icons/${s}x${s}.png`)]) {
      expect(await readFile(join(RESOURCES, file)), file).toEqual(await readFile(join(out, file)))
    }
    expect((await readdir(join(RESOURCES, 'icons'))).sort()).toEqual(SIZES.map((s) => `${s}x${s}.png`).sort())
  })

  it('every size is square, as named', async () => {
    for (const size of SIZES) expect(decode(await readFile(join(RESOURCES, 'icons', `${size}x${size}.png`))).size).toBe(size)
    expect(decode(await readFile(join(RESOURCES, 'icon.png'))).size).toBe(512)
  })

  it('keeps the frame and palette of the original icon', async () => {
    const icon = decode(await readFile(join(RESOURCES, 'icon.png')))
    expect(pixel(icon, 0, 0)).toEqual([0, 0, 0, 0]) // transparent corner outside the rounded tile
    expect(pixel(icon, 256, 20)).toEqual([125, 137, 142, 255]) // grey border
    expect(pixel(icon, 256, 40)).toEqual([38, 42, 45, 255]) // dark fill
    expect(pixel(icon, 420, 100)).toEqual([111, 183, 168, 255]) // teal blade tip cell (row 0, col 8)
    const colours = new Set<string>()
    for (let i = 0; i < icon.rgba.length; i += 4) colours.add([...icon.rgba.subarray(i, i + 4)].join(','))
    expect([...colours].sort()).toEqual(['0,0,0,0', '111,183,168,255', '125,137,142,255', '38,42,45,255'])
  })

  it('has no see-through pixel inside the tile at tray sizes', async () => {
    for (const size of [16, 24, 32]) {
      const icon = decode(await readFile(join(RESOURCES, 'icons', `${size}x${size}.png`)))
      // the middle of every edge is border: opaque, because the transparent margin was cropped
      expect(pixel(icon, size / 2, 0)[3], `${size} top`).toBe(255)
      expect(pixel(icon, 0, size / 2)[3], `${size} left`).toBe(255)
      // the blade tip is still teal-ish, not dark, at the small size
      const [red = 0, green = 0] = pixel(icon, Math.round(size * 0.84), Math.round(size * 0.2))
      expect(green, `${size} tip`).toBeGreaterThan(red + 30)
    }
  })
})
