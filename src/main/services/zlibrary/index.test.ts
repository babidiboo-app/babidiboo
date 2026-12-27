import { createHash } from 'node:crypto'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { bytes, debridDeps, debridJob, fakeCdn, fakeClock, insertDownload, recorder, workDir } from '../../../../test/helpers/debrid-harness'
import { replay, type ReplayStep } from '../../../../test/helpers/http'
import { createPoliteClient } from '../../http/polite'
import { SOCKS_REFUSED } from '../../http/socks'
import type { FileFetch } from '../debrid/download'
import type { ChosenRelease } from '../downloads/types'
import { createZlibraryService } from './index'
import type { VisitorDownload, VisitorDriver, VisitorPage } from './visitor'

const WEB = 'https://z-lib.gd'
const ONION = 'http://bookszlibb74ugqojhzhg2a63w5i2atv5bqarulgczawnbmsb6s6qead.onion'
const CDN = 'https://files.example/book'
const BOOK = Buffer.concat([Buffer.from('PK\x03\x04'), bytes(3000)])
const ERROR_PAGE = Buffer.from('<!DOCTYPE html><html><body>Something went wrong</body></html>')
const READING: VisitorPage = { title: 'Checking your browser before accessing', text: '', checking: true }
const LIMIT: VisitorPage = {
  title: 'Z-Library',
  text: 'Daily limit reached. There are more than 5 downloads from your IP 127.0.0.1 during last 24 hours. Please sign in.',
  checking: false
}

type Copy = Extract<ChosenRelease, { source: 'zlibrary' }>
const copy = (over: Partial<Copy> = {}): Copy => ({
  source: 'zlibrary',
  id: '6786882',
  hash: '6f7a2c',
  dl: '/dl/YDXYjKZPzb',
  title: 'Emma',
  author: 'Jane Austen',
  extension: 'epub',
  sizeBytes: BOOK.length,
  md5: createHash('md5').update(BOOK).digest('hex'),
  ...over
})

const FILE_URL = `${WEB}/eapi/book/6786882/6f7a2c/file`
const PROFILE_URL = `${WEB}/eapi/user/profile`
const loginOk: ReplayStep = {
  method: 'POST',
  url: `${WEB}/eapi/user/login`,
  body: { success: 1, user: { id: 42, email: 'a@b.c', remix_userkey: 'SESSIONKEY', downloads_limit: 10, downloads_today: 3 } }
}
const fileOk: ReplayStep = { url: FILE_URL, body: { success: 1, file: { allowDownload: true, downloadLink: CDN, extension: 'epub' } } }
const unreachable = (code: string): Error => Object.assign(new Error('no way there'), { code })

/** A hidden window that shows `pages` one look after the other (the last one stays), then hands over `file` if there is one. */
function fakeWindow(pages: (VisitorPage | null)[], file?: Buffer) {
  const seen = { opened: [] as string[], closed: 0 }
  const driver: VisitorDriver = {
    open(saveTo) {
      let looks = 0
      let download: VisitorDownload | null = null
      return {
        load: async (url) => void seen.opened.push(url),
        async page() {
          const page = pages[Math.min(looks++, pages.length - 1)] ?? null
          if (file && looks >= pages.length) {
            writeFileSync(saveTo, file)
            download = { state: 'completed', received: file.length, total: file.length }
          }
          return page
        },
        download: () => download,
        close: () => void seen.closed++
      }
    }
  }
  return { driver, seen }
}

function setup(steps: ReplayStep[], options: { onion?: ReplayStep[]; fetch?: FileFetch; driver?: VisitorDriver } = {}) {
  const web = replay(steps)
  const onion = replay(options.onion ?? [])
  const { deps, db, settings } = debridDeps(web)
  insertDownload(db)
  const leases = { open: 0 }
  const clock = fakeClock()
  const service = createZlibraryService(deps, {
    tor: options.onion
      ? {
          acquire: async () => {
            leases.open++
            return { socks: '127.0.0.1:9', release: () => void leases.open-- }
          }
        }
      : null,
    torHttp: () => createPoliteClient({ transport: onion.transport, sleep: async () => {} }),
    fetch: options.fetch ?? (() => Promise.reject(new Error('no file expected'))),
    driver:
      options.driver ??
      ({
        open: () => {
          throw new Error('no window expected')
        }
      } satisfies VisitorDriver),
    sleep: clock.sleep,
    now: clock.now
  })
  const dir = workDir()
  const job = (release: Partial<Copy> = {}) =>
    debridJob(dir, { release: copy(release), items: [{ itemId: 1, kind: 'book', fileIndex: null }] })
  return { service, web, onion, db, settings, leases, clock, dir, job }
}

const never = new AbortController().signal

describe('search', () => {
  const book = {
    id: 6786882,
    hash: '6f7a2c',
    title: 'Emma',
    author: 'Jane Austen',
    volume: '5',
    year: 2020,
    language: 'English',
    extension: 'EPUB',
    series: 'Austens',
    filesize: 326551,
    md5: 'd0695c9c06a54ec12bf559247cf65ea3',
    dl: '/dl/YDXYjKZPzb',
    publisher: 'Mariner',
    edition: '2nd',
    identifier: '978-0618002245,b002ria062',
    pages: 474,
    cover: 'https://a.cdn-zlib.sk/covers300/emma.jpg'
  }

  it('reads the copies, leaves out what it cannot fetch, and asks for the language and formats', async () => {
    const { service, web } = setup([
      {
        method: 'POST',
        url: `${WEB}/eapi/book/search`,
        body: { success: 1, books: [book, { ...book, id: 2, volume: '', language: 'Polish', dl: null, md5: '', pages: 0, cover: '/img/cover-not-exists.png' }, { ...book, hash: '../x' }] }
      }
    ])
    const found = await service.search({ text: 'emma austen', language: 'fr', extensions: ['epub', 'pdf'] })
    expect(found).toEqual([
      {
        id: '6786882',
        hash: '6f7a2c',
        dl: '/dl/YDXYjKZPzb',
        title: 'Emma',
        author: 'Jane Austen',
        series: 'Austens',
        volume: 5,
        year: 2020,
        publisher: 'Mariner',
        edition: '2nd',
        identifiers: ['9780618002245', 'B002RIA062'],
        pages: 474,
        coverUrl: 'babi-img://books/zl/a.cdn-zlib.sk/covers300/emma.jpg',
        language: 'en',
        extension: 'epub',
        sizeBytes: 326551,
        md5: 'd0695c9c06a54ec12bf559247cf65ea3'
      },
      expect.objectContaining({ id: '2', volume: null, language: null, dl: null, md5: null, pages: null, coverUrl: null })
    ])
    const sent = new URLSearchParams(String(web.requests[0]!.body))
    expect(sent.get('message')).toBe('emma austen')
    expect(sent.getAll('languages[]')).toEqual(['french'])
    expect(sent.getAll('extensions[]')).toEqual(['epub', 'pdf'])
  })

  it('goes through the onion address when the web one is blocked, and starts there next time', async () => {
    const answer: ReplayStep = { method: 'POST', url: `${ONION}/eapi/book/search`, body: { success: 1, books: [book] } }
    const { service, web, onion, leases } = setup([{ method: 'POST', url: `${WEB}/eapi/book/search`, status: 200, body: '<html>Blocked</html>' }], {
      // Just after Tor starts it refuses the first connection.
      onion: [{ ...answer, fail: unreachable(SOCKS_REFUSED) }, answer, answer]
    })
    expect(await service.search({ text: 'emma' })).toHaveLength(1)
    expect(await service.search({ text: 'emma' })).toHaveLength(1)
    web.assertDone()
    onion.assertDone()
    expect(leases.open).toBe(0)
  })

  it('does not take one server error for a blocked address: the download still goes there', async () => {
    const window = fakeWindow([READING, LIMIT])
    const { service, onion, job } = setup([{ method: 'POST', url: `${WEB}/eapi/book/search`, status: 500, body: '<html>Oops</html>' }], {
      onion: [{ method: 'POST', url: `${ONION}/eapi/book/search`, body: { success: 1, books: [book] } }],
      driver: window.driver
    })
    expect(await service.search({ text: 'emma' })).toHaveLength(1)
    onion.assertDone()
    // The window was opened and the site itself answered (here: its daily limit).
    await expect(service.fetch(job(), recorder().report, never)).rejects.toMatchObject({ name: 'DailyLimit' })
  })
})

describe('login', () => {
  it('keeps the session and never the password', async () => {
    const setSecret = vi.fn()
    const { service, settings, web } = setup([loginOk])
    const original = settings.setSiteSecret
    settings.setSiteSecret = (site, value) => {
      setSecret(value)
      original(site, value)
    }
    expect(await service.login({ email: ' a@b.c ', password: 'hunter2' })).toEqual({
      ok: true,
      status: { loggedIn: true, email: 'a@b.c', perDay: 10, today: 3 }
    })
    expect(new URLSearchParams(String(web.requests[0]!.body)).get('password')).toBe('hunter2')
    expect(setSecret).toHaveBeenCalledOnce()
    expect(setSecret.mock.calls[0]![0]).toContain('SESSIONKEY')
    expect(setSecret.mock.calls[0]![0]).not.toContain('hunter2')
  })

  it.each([
    ['wrongLogin', { body: { success: 0, error: 'Incorrect email or password' } }],
    ['refused', { status: 400, body: { success: 0, error: 'Authorization failed' } }],
    ['unreachable', { fail: unreachable('ENOTFOUND') }]
  ])('says %s', async (reason, answer) => {
    const { service } = setup([{ method: 'POST', url: `${WEB}/eapi/user/login`, ...answer }])
    expect(await service.login({ email: 'a@b.c', password: 'x' })).toEqual({ ok: false, reason })
    expect(await service.status()).toEqual({ loggedIn: false })
  })

  it('stays logged in while the site is out of reach, and logs out when the site forgot the session', async () => {
    const { service } = setup([
      loginOk,
      { url: PROFILE_URL, fail: unreachable('ENOTFOUND') },
      { url: PROFILE_URL, status: 403, body: { success: 0, error: 'Please login' } }
    ])
    await service.login({ email: 'a@b.c', password: 'x' })
    expect(await service.status()).toEqual({ loggedIn: true, email: 'a@b.c', perDay: null, today: null })
    expect(await service.status()).toEqual({ loggedIn: false })
    // No further request: nothing is remembered any more.
    expect(await service.status()).toEqual({ loggedIn: false })
  })
})

describe('download with an account', () => {
  it('is used once the visitor limit is reached, and shows the session to nobody but the site', async () => {
    const cdn = fakeCdn({ [CDN]: BOOK })
    const headers: Record<string, string>[] = []
    const { service, web, job } = setup([loginOk, fileOk], {
      driver: fakeWindow([READING, LIMIT]).driver,
      fetch: (url, init) => {
        headers.push(init.headers)
        return cdn.fetch(url, init)
      }
    })
    await service.login({ email: 'a@b.c', password: 'x' })
    const [file] = await service.fetch(job(), recorder().report, never)
    expect(file!.itemId).toBe(1)
    expect(file!.path).toMatch(/\.epub$/)
    expect(readFileSync(file!.path).equals(BOOK)).toBe(true)

    expect(web.requests[1]!.headers!.cookie).toContain('SESSIONKEY')
    // Followed redirects would carry the session or the password to another host.
    expect(web.requests.map((r) => r.redirect)).toEqual(['manual', 'manual'])
    expect(headers.length).toBeGreaterThan(0)
    expect(JSON.stringify(headers)).not.toMatch(/cookie|SESSIONKEY/i)
  })

  it('tells a used-up day from a copy the site does not give', async () => {
    const noFile: ReplayStep = { url: FILE_URL, body: { success: 1, file: { allowDownload: false } } }
    const day = (today: number): ReplayStep => ({ url: PROFILE_URL, body: { success: 1, user: { downloads_limit: 10, downloads_today: today } } })
    const { service, job } = setup([loginOk, noFile, day(10), noFile, day(4)])
    await service.login({ email: 'a@b.c', password: 'x' })
    // Without a download page only an account can ask for the file.
    await expect(service.fetch(job({ dl: null }), () => {}, never)).rejects.toMatchObject({ name: 'DailyLimit', loggedIn: true })
    await expect(service.fetch(job({ dl: null }), () => {}, never)).rejects.toMatchObject({ code: 'noSource' })
  })

  it('never keeps a web page as the book', async () => {
    const { service, job, dir } = setup([loginOk, fileOk, { url: PROFILE_URL, body: { success: 1, user: { downloads_limit: 10, downloads_today: 1 } } }], {
      fetch: async () => new Response(ERROR_PAGE, { headers: { 'content-type': 'text/html; charset=utf-8' } })
    })
    await service.login({ email: 'a@b.c', password: 'x' })
    await expect(service.fetch(job({ dl: null, md5: null, sizeBytes: null }), () => {}, never)).rejects.toMatchObject({ code: 'noSource' })
    expect(existsSync(join(dir, 'book.epub'))).toBe(false)
  })

  it('is left alone while a visitor can still download', async () => {
    const { service, web, job } = setup([loginOk], { driver: fakeWindow([READING, READING], BOOK).driver })
    await service.login({ email: 'a@b.c', password: 'x' })
    const [file] = await service.fetch(job(), () => {}, never)
    expect(readFileSync(file!.path).equals(BOOK)).toBe(true)
    web.assertDone()
  })

  it('counts as logged out at the limit when the site forgot the session, so the person can be asked again', async () => {
    const { service, job } = setup([loginOk, { url: FILE_URL, status: 403, body: { success: 0, error: 'Please login' } }], { driver: fakeWindow([LIMIT]).driver })
    await service.login({ email: 'a@b.c', password: 'x' })
    await expect(service.fetch(job(), () => {}, never)).rejects.toMatchObject({ name: 'DailyLimit', loggedIn: false })
    expect(await service.status()).toEqual({ loggedIn: false })
  })
})

describe('download as a visitor', () => {
  it('waits for the browser check and takes the file, once', async () => {
    const { driver, seen } = fakeWindow([null, READING, READING], BOOK)
    const { service, job } = setup([], { driver })
    const progress = recorder()
    const [file] = await service.fetch(job(), progress.report, never)
    expect(readFileSync(file!.path).equals(BOOK)).toBe(true)
    expect(progress.last).toMatchObject({ stage: 'downloading', progress: 1 })
    // The app stopped before the book was placed: it is not downloaded a second time.
    await service.fetch(job(), () => {}, never)
    expect(seen).toEqual({ opened: [`${WEB}/dl/YDXYjKZPzb`], closed: 1 })
  })

  it('reports the daily limit, and spares the other rows a window until it may have ended', async () => {
    const { driver, seen } = fakeWindow([READING, LIMIT])
    const { service, job, clock } = setup([], { driver })
    const limited = { name: 'DailyLimit', loggedIn: false }
    await expect(service.fetch(job(), () => {}, never)).rejects.toMatchObject(limited)
    await expect(service.fetch(job(), () => {}, never)).rejects.toMatchObject(limited)
    expect(seen.opened).toHaveLength(1)
    clock.advance(11 * 60_000)
    await expect(service.fetch(job(), () => {}, never)).rejects.toMatchObject(limited)
    expect(seen).toMatchObject({ opened: { length: 2 }, closed: 2 })
  })

  it.each([
    ['a web page', ERROR_PAGE, { md5: null, sizeBytes: null }],
    ['another file', Buffer.concat([BOOK, Buffer.from('x')]), {}]
  ])('refuses %s handed over as the book', async (_what, sent, listed) => {
    const { driver } = fakeWindow([READING], sent)
    const { service, job, dir } = setup([], { driver })
    await expect(service.fetch(job(listed), () => {}, never)).rejects.toMatchObject({ code: 'noSource' })
    expect(existsSync(join(dir, 'book.epub'))).toBe(false)
    expect(existsSync(join(dir, 'visitor.part'))).toBe(false)
  })

  it('closes the window when stopped, lets the next book through, and leaves nothing after a cancel', async () => {
    const stop = new AbortController()
    const next = fakeWindow([READING], BOOK)
    let closed = 0
    let windows = 0
    const driver: VisitorDriver = {
      open(saveTo) {
        if (windows++ > 0) return next.driver.open(saveTo)
        writeFileSync(saveTo, BOOK.subarray(0, 100))
        return {
          load: async () => {},
          page: async () => READING,
          download: () => {
            stop.abort()
            return { state: 'running', received: 100, total: BOOK.length }
          },
          close: () => void closed++
        }
      }
    }
    const { service, job, dir } = setup([], { driver })
    const stopped = service.fetch(job(), () => {}, stop.signal)
    const waiting = service.fetch(job(), () => {}, never)
    await expect(stopped).rejects.toMatchObject({ name: 'AbortError' })
    expect(closed).toBe(1)
    expect(readFileSync((await waiting)[0]!.path).equals(BOOK)).toBe(true)
    expect(existsSync(join(dir, 'visitor.part'))).toBe(false)
    await service.discard(job())
    expect(existsSync(dir)).toBe(false)
  })
})
