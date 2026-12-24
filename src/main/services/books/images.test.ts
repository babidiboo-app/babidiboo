import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createPoliteClient, type HttpRequest } from '../../http/polite'
import { createBookPictures } from './images'

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 1])

describe('createBookPictures', () => {
  let userData: string
  beforeEach(async () => {
    userData = await mkdtemp(join(tmpdir(), 'babi-books-'))
  })
  afterEach(() => rm(userData, { recursive: true, force: true }))

  function build() {
    const asked: string[] = []
    const gate = Promise.withResolvers<void>()
    const transport = async (request: HttpRequest) => {
      asked.push(/(\d+)-L/.exec(request.url)![1]!)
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
    const left = Promise.allSettled(['ol/1', 'ol/2', 'ol/3'].map((path) => pictures.image(path)))
    await expect.poll(() => asked).toEqual(['1'])

    pictures.openPage('ol:OL1W')
    const cover = pictures.image('ol/9')
    answer()

    expect((await cover)?.headers.get('content-type')).toBe('image/jpeg')
    expect(asked).toEqual(['1', '9'])
    for (const dropped of await left) expect(dropped).toMatchObject({ status: 'rejected', reason: { code: 'CANCELLED' } })
    // Shown again: asked again.
    expect((await pictures.image('ol/2'))?.status).toBe(200)
  })

  it('keeps the covers of a page that refreshes itself', async () => {
    const { pictures, asked, answer } = build()
    pictures.openPage('search dune')
    const covers = Promise.all(['ol/1', 'ol/2'].map((path) => pictures.image(path)))
    await expect.poll(() => asked).toEqual(['1'])
    pictures.openPage('search dune')
    answer()
    expect((await covers).map((cover) => cover?.status)).toEqual([200, 200])
  })
})
