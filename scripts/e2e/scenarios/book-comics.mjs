// Comics, end to end, with free ones only: xkcd volume 0 (Randall Munroe, free to share) taken from a torrent
// row in Interactive, and Give My Regards to Black Jack (Shuho Sato, who allows free sharing) through "Whole
// series", which Auto must finish by itself with every volume. Then the last step of Auto for an audiobook
// in the smallest window (960×600), looked at and closed. Each part is tried even when the one before it failed.
// --only xkcd,series,window: some parts only.
// Run: BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/book-comics.mjs
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { unzipSync } from 'fflate'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    only: { type: 'string', default: 'xkcd,series,window' }
  }
})
const parts = opts.only.split(',')

const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'book-comics' })
const { step, pace, page } = session
const dialog = page.locator('[role=dialog]')

/** Searches, opens the matching card and fails on an error screen; returns what the page shows. */
async function openBook(query, match) {
  const found = await session.search('books', query)
  await session.screenshot(`search-${query}`)
  if (found.alert || !found.rows) throw new Error(`search: ${found.alert ?? 'no results'}`)
  const names = (await page.locator('#scroll article.card button.tl').allTextContents()).map((name) => name.trim())
  const shown = await session.openResult(match)
  if (shown.alert) throw new Error(`page: ${shown.alert}`)
  await session.screenshot(`page-${query}`)
  return { results: names.slice(0, 8), ...shown }
}

const downloadIds = async () => (await session.call('downloads.list')).map(({ id }) => id)

/** Waits until every download started since `known` ended, and no other followed for `quietMs`. */
async function allEnded(shot, known, quietMs) {
  let quietSince = null
  const rows = await until(
    'the downloads to end',
    async () => {
      const notNow = page.locator('[role=dialog] button').filter({ hasText: /^\s*Not now\s*$/ })
      if (await notNow.isVisible()) {
        await session.screenshot('daily-limit')
        await notNow.click()
      }
      const fresh = (await session.call('downloads.list')).filter(({ id }) => !known.includes(id))
      const ended = fresh.length > 0 && fresh.every(({ state }) => ['done', 'failed'].includes(state))
      quietSince = ended ? (quietSince ?? Date.now()) : null
      return ended && Date.now() - quietSince >= quietMs ? fresh : null
    },
    20 * 60_000,
    1000
  )
  await session.tab('downloads')
  await session.screenshot(shot)
  const told = rows.map(({ title, state, method, error }) => ({ title, state, method, error }))
  if (rows.some(({ state }) => state !== 'done')) throw new Error(JSON.stringify(told))
  return told
}

const booksOnDisk = () =>
  readdirSync(join(session.media, 'books'), { recursive: true })
    .filter((file) => statSync(join(session.media, 'books', file)).isFile())
    .sort()

/** What each file is: its size, and for a CBZ how many pictures it opens to. */
const inspect = (files) =>
  files.map((file) => {
    const path = join(session.media, 'books', file)
    const told = { file, mb: Math.round(statSync(path).size / 1e5) / 10 }
    if (!/\.cbz$/i.test(file)) return told
    return { ...told, pages: Object.entries(unzipSync(readFileSync(path))).filter(([name, bytes]) => /\.(?:jpe?g|png|webp|gif)$/i.test(name) && bytes.length > 0).length }
  })

function checkComics(before) {
  const files = inspect(booksOnDisk().filter((file) => !before.includes(file)))
  if (!files.some(({ file }) => /\.(?:cbz|cbr|pdf|epub)$/i.test(file)) || files.some(({ pages }) => pages === 0)) throw new Error(`no readable comic: ${JSON.stringify(files)}`)
  return files
}

const chooseEnglish = async () => {
  await dialog.getByRole('button', { name: 'English', exact: true }).click()
}

/** Opens Interactive on the page shown and downloads its first torrent copy, once its file name in Details matches. */
async function takeTorrent(shot, match) {
  await page.locator('#scroll .hero .btns .btn').filter({ hasText: 'Interactive' }).first().click()
  const rows = page.locator('#scroll .list .shop-r')
  const torrent = rows.filter({ hasNot: page.locator('.s', { hasText: 'Z-Library' }) }).first()
  // A site behind a human check nobody passes here keeps the list open for minutes: the wanted copy is enough.
  await until(
    'a torrent copy',
    async () => {
      if (await dialog.getByRole('button', { name: 'English', exact: true }).isVisible()) await chooseEnglish()
      return (await torrent.count()) > 0
    },
    180_000
  )
  await torrent.getByRole('button', { name: 'Details' }).click()
  await session.screenshot(shot)
  const offered = (await rows.allInnerTexts()).map((text) => text.replace(/\s+/g, ' ').slice(0, 160))
  const taken = (await torrent.innerText()).replace(/\s+/g, ' ')
  if (!match.test(taken)) throw new Error(`another book: ${taken}`)
  await torrent.getByRole('button', { name: 'Download this copy' }).click()
  return { offered: offered.slice(0, 12), taken }
}

try {
  if (parts.includes('xkcd')) {
    const known = await downloadIds()
    const onDisk = booksOnDisk()
    await pace()
    await step('xkcd: a torrent copy in Interactive', async () => {
      const opened = await openBook('xkcd', /^xkcd$/i)
      return { ...opened, ...(await takeTorrent('xkcd-copies', /xkcd/i)) }
    }, { soft: true })
    if (session.report.steps.at(-1).ok) {
      await step('xkcd: downloaded', () => allEnded('downloads-xkcd', known, 5000), { soft: true })
      await step('xkcd: readable files', () => checkComics(onDisk), { soft: true })
    }
  }

  if (parts.includes('series')) {
    const known = await downloadIds()
    const onDisk = booksOnDisk()
    let seriesVolumes = 0
    await pace()
    await step('Black Jack: Whole series, taken by Auto', async () => {
      const opened = await openBook('say hello to black jack', /black jack/i)
      const volumes = await page.locator('#scroll .ep').count()
      await page.locator('#scroll .hero .btns .btn.pri').filter({ hasText: 'Whole series' }).click()
      await dialog.waitFor()
      await session.screenshot('series-language')
      await chooseEnglish()
      const note = page.locator('.grab-note[role=status]').filter({ hasText: 'try Interactive' })
      const auto = await until(
        'Auto to start or give up',
        async () => ((await note.count()) ? 'left to Interactive' : (await downloadIds()).some((id) => !known.includes(id)) ? 'taken' : null),
        180_000
      )
      await session.screenshot('series-auto')
      if (auto !== 'taken') throw new Error(auto)
      seriesVolumes = volumes
      return { ...opened, volumes, auto }
    }, { soft: true })
    if (session.report.steps.at(-1).ok) {
      await step('Black Jack: downloaded', () => allEnded('downloads-series', known, 60_000), { soft: true })
      await step('Black Jack: every volume, readable', () => {
        const files = checkComics(onDisk)
        const comics = files.filter(({ pages }) => pages > 0)
        if (seriesVolumes === 0 || comics.length !== seriesVolumes) throw new Error(`${comics.length} of ${seriesVolumes} volumes: ${JSON.stringify(files)}`)
        return files
      }, { soft: true })
    }
  }

  if (parts.includes('window')) {
    await pace()
    await step('audiobook: the last step of Auto in a 960×600 window', async () => {
      const win = await session.app.browserWindow(page)
      await win.evaluate((w) => w.setContentSize(960, 600))
      await until('the small window', () => page.evaluate(() => innerWidth === 960 && innerHeight === 600), 10_000)
      await openBook('Pride and Prejudice audiobook', /^pride and prejudice/i)
      await session.autoDownload()
      await dialog.locator('.kinds button').filter({ hasText: 'Audiobook' }).click()
      await chooseEnglish()
      await dialog.locator('.gal.dl .ed').first().waitFor({ timeout: 90_000 })
      await session.screenshot('audiobook-last-step-960x600')
      const fit = await page.evaluate(() => {
        const box = document.querySelector('[role=dialog]').getBoundingClientRect()
        const wide = [...document.querySelectorAll('[role=dialog] *')].filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible')
        const first = document.querySelector('[role=dialog] .gal.dl .ed .fmt button')?.getBoundingClientRect()
        return {
          dialog: [box.left, box.top, box.right, box.bottom].map(Math.round),
          cut: wide.map((el) => `${el.className}: ${el.textContent.trim().slice(0, 60)}`),
          firstButton: first ? [first.left, first.top, first.right, first.bottom].map(Math.round) : null
        }
      })
      if (fit.dialog[0] < 0 || fit.dialog[1] < 0 || fit.dialog[2] > 960 || fit.dialog[3] > 600) throw new Error(`outside the window: ${JSON.stringify(fit)}`)
      return fit
    }, { soft: true })
  }
} catch {
  // Recorded in the report by step().
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
