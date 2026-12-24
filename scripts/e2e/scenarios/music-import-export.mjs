// Import from another service, end to end, on a person's real export: Spotify's my_spotify_data.zip or
// Amazon's "Amazon Music.zip". Main reads it, the Import screen is driven like a person (the service → the
// file → the checklist), every line is matched to the music catalog, and the first found song is sent to
// Auto and downloaded. Unlike music-import.mjs and music-import-deezer.mjs, nothing about the songs is
// known in advance: the report lists each line with what the catalog made of it.
// The export is personal data, so it is never committed: pass its path. The path must be outside /tmp:
// run.sh gives the app a fresh /tmp.
// --no-download: stop at the checklist.
// Run: BABI_E2E_VPN=0 BABI_E2E_TIMEOUT=3600 scripts/e2e/run.sh scripts/e2e/scenarios/music-import-export.mjs --source amazon --file <Amazon Music.zip>
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { strToU8, zipSync } from 'fflate'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    source: { type: 'string' },
    file: { type: 'string' },
    'no-download': { type: 'boolean', default: false }
  }
})
/** The card's name on the first step, and the reason a file of the other service is refused with. */
const SOURCES = {
  spotify: { card: 'Spotify', wrong: 'noSpotifyLines', other: zipSync({ 'Your Music Library/Playlists.csv': strToU8('"Track Name","Track Artist Name"\n"Numb","Linkin Park"\n') }) },
  amazon: { card: 'Amazon Music', wrong: 'notAmazon', other: zipSync({ 'Spotify Account Data/YourLibrary.json': strToU8('{"tracks":[]}') }) }
}
const source = SOURCES[opts.source]
if (!source) throw new Error('--source spotify|amazon is required')
if (!opts.file) throw new Error('--file <the export> is required')
const BYTES = readFileSync(opts.file)
const NAME = opts.file.split('/').pop()

const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: `music-import-${opts.source}` })
const { step, pace, page } = session

/** import.read as the screen calls it: the file's bytes as a Uint8Array. */
const call = (s, name, bytes) =>
  page.evaluate(([s, n, b]) => window.babi.call('import.read', { source: s, name: n, bytes: new Uint8Array(b) }), [s, name, [...bytes]])

try {
  const file = await step('read the export', async () => {
    const answer = await call(opts.source, NAME, BYTES)
    if (!answer.ok) throw new Error(`import.read: ${answer.error.code} ${answer.error.message}`)
    const { items } = answer.value
    if (items.some((i) => !i.artist || !i.title)) throw new Error('a line without an artist or a title')
    const groups = {}
    for (const i of items) groups[i.group] = (groups[i.group] ?? 0) + 1
    return { lines: items.length, groups, playlists: [...new Set(items.map((i) => i.playlist).filter(Boolean))] }
  })
  await step('the other service’s file is refused with a reason', async () => {
    const answer = await call(opts.source, 'other.zip', source.other)
    if (answer.ok || answer.error.message !== source.wrong) throw new Error(`${source.wrong} expected, got ${JSON.stringify(answer)}`)
    return answer.error.message
  })

  await pace()
  await step(`Import screen: ${source.card}, then the file`, async () => {
    await session.tab('import')
    await page.locator('#scroll button.pick').filter({ hasText: source.card }).click()
    await page.locator('#scroll .import-foot .btn.pri').click()
    await page.locator('[data-testid=file-input]').setInputFiles(opts.file)
    await page.locator('#scroll [role=tab]').first().waitFor({ timeout: 30_000 })
  })
  const shown = await step('checklist settles', async () => {
    // MusicBrainz answers about one question a second, so a long library takes a while.
    await until('all lines matched', () => page.locator('#scroll .note.pending').count().then((n) => n === 0), 50 * 60_000, 2000)
    const rows = []
    for (const tab of await page.locator('#scroll [role=tab]').all()) {
      await tab.click()
      for (const row of await page.locator('#scroll .list .row').all()) {
        rows.push({
          tab: (await tab.textContent()).trim(),
          name: (await row.locator('.nm').textContent()).trim(),
          sub: (await row.locator('.sub').allTextContents()).map((s) => s.trim()).join(' | '),
          status: (await row.locator('.st').first().textContent()).trim(),
          ticked: await row.locator('input[type=checkbox]').isChecked()
        })
      }
    }
    const statuses = {}
    for (const r of rows) statuses[r.status] = (statuses[r.status] ?? 0) + 1
    if (rows.length !== file.lines) throw new Error(`${file.lines} lines read, ${rows.length} rows shown`)
    if (!statuses.Found) throw new Error(`no line found in the catalog: ${JSON.stringify(rows)}`)
    return { statuses, rows }
  })
  await session.screenshot('checklist')

  if (!opts['no-download']) {
    const pick = shown.rows.find((r) => r.status === 'Found' && r.ticked && !r.tab.startsWith('Albums'))
    if (!pick) throw new Error('no ticked found song to download')
    await pace()
    await step(`download only ${pick.name}`, async () => {
      for (const tab of await page.locator('#scroll [role=tab]').all()) {
        await tab.click()
        await page.locator('#scroll .import-filters button').filter({ hasText: 'Select none' }).click()
      }
      await page.locator('#scroll [role=tab]').filter({ hasText: pick.tab }).click()
      // The tick is main's: the box turns on once main has stored it.
      const box = page.getByRole('checkbox', { name: `Download “${pick.name}”` }).first()
      await box.click()
      await until(`${pick.name} ticked`, () => box.isChecked(), 30_000, 500)
      await page.locator('#scroll .import-foot .btn.pri').filter({ hasText: 'Download 1' }).click()
      const row = page.locator('#scroll .list .row').filter({ hasText: pick.name }).first()
      await until(`${pick.name} sent to Auto`, () => row.locator('.acts').textContent().then((t) => (/Adding/.test(t) ? null : t.trim())), 20 * 60_000, 1000)
      const outcome = (await row.locator('.acts').textContent()).trim()
      await session.screenshot('song-sent')
      if (outcome !== 'Added') throw new Error(`${pick.name}: ${outcome}`)
      return { song: pick.name, sub: pick.sub, outcome }
    })
    await step('the song downloaded', async () => {
      const words = pick.name.toLowerCase().replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/)[0]
      const row = await session.waitDownload(new RegExp(words, 'i'))
      if (row.state !== 'done') throw new Error(`${pick.name} ${row.state}`)
      return { title: row.title, state: row.state }
    })
    await step('check and delete the files', () => session.verifyAndDeleteMedia())
  }
} catch {
  // Recorded in the report by step().
} finally {
  const report = await session.finish()
  process.exitCode = report.ok ? 0 : 1
}
