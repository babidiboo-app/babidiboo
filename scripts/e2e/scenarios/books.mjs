// Books, end to end: search and open a book, a comic series and a manga, then Auto on a public-domain book
// (Pride and Prejudice, in English) and check that a real EPUB landed in the books folder.
// --no-download: stop at the pages.
// Run: BABI_E2E_SOCKS=<ip:port> scripts/e2e/run.sh scripts/e2e/scenarios/books.mjs
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { strFromU8, unzipSync } from 'fflate'
import { startSession } from '../lib.mjs'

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
      await session.autoDownload()
      const english = page.locator('[role=dialog] button').filter({ hasText: /^\s*English\s*$/ })
      await english.waitFor({ timeout: 30_000 })
      await session.screenshot('language')
      await english.click()
    })
    await step('downloaded', async () => {
      const states = []
      const row = await session.waitDownload(/pride and prejudice/i, {
        timeoutMs: 15 * 60_000,
        onRow: (r) => {
          if (states.at(-1) !== r.state) states.push(r.state)
        }
      })
      await session.tab('downloads')
      await session.screenshot('downloads')
      if (row.state !== 'done') throw new Error(JSON.stringify(row))
      return { method: row.method, states }
    })
    await step('the file is a real EPUB', () => {
      const files = readdirSync(join(session.media, 'books'), { recursive: true }).filter((file) => file.endsWith('.epub'))
      if (files.length !== 1) throw new Error(`one EPUB expected: ${files.join(', ') || 'none'}`)
      const parts = unzipSync(readFileSync(join(session.media, 'books', files[0])))
      if (!parts.mimetype || strFromU8(parts.mimetype).trim() !== 'application/epub+zip') throw new Error(`${files[0]} is not an EPUB`)
      return { file: files[0], parts: Object.keys(parts).length }
    })
  }
} catch {
  // Recorded in the report by step().
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
