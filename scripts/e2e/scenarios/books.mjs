// Books, end to end: search and open a book, a comic series and a manga, then Auto on a public-domain book
// (Pride and Prejudice, in English) and check that a real EPUB landed in the books folder. Then the same book
// read aloud by LibriVox's volunteers (free of rights too), found with "audiobook" typed after its title.
// --no-download: stop at the pages.
// Run: BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/books.mjs
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { strFromU8, unzipSync } from 'fflate'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    'no-download': { type: 'boolean', default: false }
  }
})

const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'books' })
const { step, pace, page } = session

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

/** Waits for the newest download to finish. Z-Library's daily limit is met with "Not now": another copy is taken. */
async function newestDone(shot, known) {
  const states = []
  const row = await until(
    'the download to finish',
    async () => {
      const notNow = page.locator('[role=dialog] button').filter({ hasText: /^\s*Not now\s*$/ })
      if (await notNow.isVisible()) {
        await session.screenshot('daily-limit')
        await notNow.click()
        states.push('daily limit: Not now')
      }
      const row = (await session.call('downloads.list')).find(({ id }) => !known.includes(id))
      if (row && states.at(-1) !== row.state) states.push(row.state)
      return row && ['done', 'failed'].includes(row.state) ? row : null
    },
    20 * 60_000,
    1000
  )
  await session.tab('downloads')
  await session.screenshot(shot)
  if (row.state !== 'done') throw new Error(JSON.stringify(row))
  return { id: row.id, method: row.method, states }
}

/** Auto's window, up to the editions found: ebook or audiobook, then English. */
async function chooseEditions(kind) {
  await session.autoDownload()
  const dialog = page.locator('[role=dialog]')
  await dialog.locator('.kinds button').filter({ hasText: kind }).click()
  await dialog.getByRole('button', { name: 'English', exact: true }).waitFor()
  await session.screenshot(`language-${kind}`)
  await dialog.getByRole('button', { name: 'English', exact: true }).click()
  await dialog.locator('.gal.dl .ed').first().waitFor({ timeout: 90_000 })
  await session.screenshot(`editions-${kind}`)
  return { dialog, offered: await dialog.locator('.gal.dl .ed').allInnerTexts() }
}

const downloadIds = async () => (await session.call('downloads.list')).map(({ id }) => id)

const booksOnDisk = (extension) => readdirSync(join(session.media, 'books'), { recursive: true }).filter((file) => extension.test(file)).sort()

try {
  for (const [query, match] of [
    ['Saga', /saga/i],
    ['One Piece', /one piece/i],
    ['Pride and Prejudice', /pride and prejudice/i]
  ]) {
    await pace()
    await step(`search and open ${query}`, () => openBook(query, match))
  }

  if (!opts['no-download']) {
    await pace()
    await step('Auto, in English', async () => {
      const { dialog, offered } = await chooseEditions('Ebook')
      await dialog.locator('.fmt button').filter({ hasText: 'EPUB' }).first().click()
      return { offered }
    })
    // Soft: a book only Z-Library has waits for tomorrow once today's limit is used up; the audiobook is still tried.
    await step('downloaded, a real EPUB', async () => {
      const done = await newestDone('downloads', [])
      const files = booksOnDisk(/\.epub$/)
      if (files.length !== 1) throw new Error(`one EPUB expected: ${files.join(', ') || 'none'}`)
      const parts = unzipSync(readFileSync(join(session.media, 'books', files[0])))
      if (!parts.mimetype || strFromU8(parts.mimetype).trim() !== 'application/epub+zip') throw new Error(`${files[0]} is not an EPUB`)
      return { ...done, file: files[0], parts: Object.keys(parts).length }
    }, { soft: true })

    await pace()
    await step('search and open the audiobook', async () => {
      const opened = await openBook('Pride and Prejudice audiobook', /^pride and prejudice/i)
      const audiobooks = page.locator('.bk-langs button').filter({ hasText: 'Audiobooks' })
      await audiobooks.waitFor({ timeout: 90_000 })
      await audiobooks.click()
      await audiobooks.scrollIntoViewIfNeeded()
      await session.screenshot('audiobook-editions')
      return { ...opened, audiobooks: await page.locator('#scroll .gal').innerText() }
    })
    await pace()
    const before = await downloadIds()
    await step('Auto, to listen to', async () => {
      const { dialog, offered } = await chooseEditions('Audiobook')
      await dialog.locator('.gal.dl .ed').filter({ hasText: 'LibriVox' }).first().locator('.fmt button').first().click()
      return { offered }
    })
    await step('audiobook downloaded', () => newestDone('downloads-audiobook', before))
    await step('the audiobook is real sound, in order', () => {
      const files = booksOnDisk(/\.(?:mp3|m4a|m4b)$/)
      const parts = files.map((file) => {
        const probe = ['-v', 'error', '-show_entries', 'format=duration:format_tags=title,track', '-of', 'json', join(session.media, 'books', file)]
        const { format } = JSON.parse(execFileSync('ffprobe', probe, { encoding: 'utf8' }))
        return { file, seconds: Math.round(Number(format.duration)), track: format.tags?.track, title: format.tags?.title }
      })
      if (!parts.length || parts.some(({ seconds }) => !(seconds > 0))) throw new Error(`not sound: ${JSON.stringify(parts)}`)
      const tracks = parts.map(({ track }) => Number.parseInt(track, 10)).filter(Number.isFinite)
      if (tracks.some((track, i) => i > 0 && track < tracks[i - 1])) throw new Error(`out of order: ${JSON.stringify(parts)}`)
      return { count: parts.length, hours: Math.round(parts.reduce((sum, { seconds }) => sum + seconds, 0) / 360) / 10, parts }
    })
  }
} catch {
  // Recorded in the report by step().
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
