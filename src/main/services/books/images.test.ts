import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPoliteClient, type HttpRequest } from '../../http/polite'
import { aniListCover, bookImageUrl, createBookPictures, zlibraryCover } from './images'

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 1])

describe('the cover of an AniList manga', () => {
  const site = 'https://s4.anilist.co/file/anilistcdn/media/manga/cover'

  it.each([
    ['babi-img://books/al/bx30013-a_B.jpg', `${site}/large/bx30013-a_B.jpg`],
    ['babi-img://books/al/medium/20894.jpg', `${site}/medium/20894.jpg`]
  ])('%s leads back to the same address', (shown, address) => {
    expect(aniListCover(address)).toBe(shown)
    expect(bookImageUrl(shown.replace('babi-img://books/', ''))).toBe(address)
  })

  it.each([`${site}/large/default.jpg`, `${site}/medium/default.jpg`, `${site}/small/20894.jpg`, `${site}/medium/../20894.jpg`])('%s is no cover', (address) => {
    expect(aniListCover(address)).toBeNull()
  })
})

describe('the cover of a Z-Library copy', () => {
  it('goes through babi-img and back to the same address', () => {
    const address = 'https://s3proxy-alp2-covers.cdn-zlib.sk/covers300/collections/userbooks/0a1b.jpg'
    const shown = zlibraryCover(address)!
    expect(shown).toMatch(/^babi-img:\/\/books\/zl\//)
    expect(bookImageUrl(shown.replace('babi-img://books/', ''))).toBe(address)
  })

  it.each([
    'https://z-library.sk/img/cover-not-exists.png',
    'https://evil.example/covers300/a.jpg',
    'https://evil.example/x.cdn-zlib.sk/covers300/a.jpg',
    'https://cdn-zlib.sk.evil.example/covers300/a.jpg',
    'https://a.cdn-zlib.sk/covers300/../../a.jpg',
    'https://a.cdn-zlib.sk/covers300/a.jpg?to=b',
    ''
  ])('%s is no cover', (address) => {
    expect(zlibraryCover(address)).toBeNull()
    expect(bookImageUrl(address.replace(/^https:\/\//, 'zl/'))).toBeNull()
  })
})

describe('createBookPictures', () => {
  let userData: string
  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'babi-books-'))
  })
  afterEach(() => {
    vi.restoreAllMocks()
    return rm(userData, { recursive: true, force: true })
  })

  function build() {
    const asked: string[] = []
    const gate = Promise.withResolvers<void>()
    const transport = async (request: HttpRequest) => {
      const number = /(\d+)-L/.exec(request.url)?.[1]
      // AniList's covers wait in another line: they are answered at once.
      if (number === undefined) return { status: 200, headers: {}, body: JPEG }
      asked.push(number)
      await gate.promise
      request.signal?.throwIfAborted()
      return { status: 200, headers: {}, body: JPEG }
    }
    const http = createPoliteClient({ transport, sleep: async () => {} })
    const pictures = createBookPictures({ http, paths: { userData, seeding: join(userData, 's'), bin: join(userData, 'b') } })
    return { pictures, asked, answer: gate.resolve }
  }

  it('drops the covers of a left page, so the opened book does not wait behind them', async () => {
    const { pictures, asked, answer } = build()
    pictures.openPage('search dune')
    const first = pictures.image('ol/1')
    await expect.poll(() => asked).toEqual(['1'])
    const left = Promise.allSettled([first, ...['ol/2', 'ol/3'].map((path) => pictures.image(path))])

    pictures.openPage('ol:OL1W')
    const cover = pictures.image('ol/9')
    answer()

    expect((await cover)?.headers.get('content-type')).toBe('image/jpeg')
    expect(asked).toEqual(['1', '9'])
    for (const dropped of await left) expect(dropped).toMatchObject({ status: 'rejected', reason: { code: 'CANCELLED' } })
    // Shown again: asked again.
    expect((await pictures.image('ol/2'))?.status).toBe(200)
  })

  it('asks for the covers just scrolled to before those that went by', async () => {
    const { pictures, asked, answer } = build()
    pictures.openPage('search dune')
    const first = pictures.image('ol/1')
    await expect.poll(() => asked).toEqual(['1'])
    const above = [first, ...['ol/2', 'ol/3'].map((path) => pictures.image(path))]
    const later = performance.now() + 1000
    vi.spyOn(performance, 'now').mockReturnValue(later)
    const below = ['ol/8', 'ol/9'].map((path) => pictures.image(path))
    // By the time this one is asked, answered and kept, the two above have left the disk and stand in line.
    await pictures.image('al/bx1.jpg')
    answer()
    await Promise.all([...above, ...below])
    expect([asked[0], asked.slice(1, 3).sort(), asked.slice(3).sort()]).toEqual(['1', ['8', '9'], ['2', '3']])
  })

  it('keeps the covers of a page that refreshes itself', async () => {
    const { pictures, asked, answer } = build()
    pictures.openPage('search dune')
    const first = pictures.image('ol/1')
    await expect.poll(() => asked).toEqual(['1'])
    const covers = Promise.all([first, pictures.image('ol/2')])
    pictures.openPage('search dune')
    answer()
    expect((await covers).map((cover) => cover?.status)).toEqual([200, 200])
  })
})
