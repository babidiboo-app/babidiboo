// Import from Deezer, end to end, on a real Deezer export (the .xlsx from "Mes données personnelles"):
// main reads it and matches each song to the music catalog as a list, then the Import screen is driven like a person
// (Deezer → the file → the checklist) and one ticked song is sent to Auto and downloaded.
// The export is personal data, so it is never committed: pass its path. It must hold, as favourite tracks
// and in one playlist, Linkin Park's In the End (Hybrid Theory) and Numb (Meteora).
// The path must be outside /tmp: run.sh gives the app a fresh /tmp.
// --no-download: stop at the checklist.
// Run: BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/music-import-deezer.mjs --file <deezer-data_….xlsx>
import { readFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { strToU8, zipSync } from 'fflate'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    file: { type: 'string' },
    'no-download': { type: 'boolean', default: false }
  }
})
if (!opts.file) throw new Error('--file <the Deezer export .xlsx> is required')
const XLSX = readFileSync(opts.file)
const EXPECTED = { 'In the End': 'Hybrid Theory', Numb: 'Meteora' }

const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'music-import-deezer' })
const { step, pace, page } = session

/** import.read as the screen calls it: the file's bytes as a Uint8Array. */
const call = (source, name, bytes) =>
  page.evaluate(([s, n, b]) => window.babi.call('import.read', { source: s, name: n, bytes: new Uint8Array(b) }), [source, name, [...bytes]])
/** Waits until main settled the line of the newest list whose title is `title`: sent to Auto, or why not. */
async function sentOutcome(title) {
  const { id } = await session.newestList()
  return until(
    `${title} sent to Auto`,
    async () => {
      const list = await session.call('lists.get', { id })
      const item = list.items.find((i) => i.title === title)
      const outcome = item && list.lines[item.key].outcome
      return outcome && outcome !== 'queued' && outcome !== 'sending' ? outcome : null
    },
    20 * 60_000,
    2000
  )
}

const summary = (file) => file.items.map((i) => `${i.group}${i.playlist ? `(${i.playlist})` : ''}: ${i.kind} ${i.artist} – ${i.title}${i.album ? ` [${i.album}]` : ''}`)

try {
  const file = await step('read the Deezer export', async () => {
    const answer = await call('deezer', opts.file.split('/').pop(), XLSX)
    if (!answer.ok) throw new Error(`import.read: ${answer.error.code} ${answer.error.message}`)
    const groups = answer.value.items.map((i) => i.group).join(',')
    if (groups !== 'liked,liked,playlist,playlist') throw new Error(`liked ×2, playlist ×2 expected: ${summary(answer.value).join('; ')}`)
    for (const item of answer.value.items) {
      if (item.artist !== 'Linkin Park' || EXPECTED[item.title] !== item.album) throw new Error(`unexpected line: ${summary(answer.value).join('; ')}`)
    }
    return answer.value
  })
  await step('a wrong file is refused with a reason', async () => {
    const spotify = zipSync({ 'Spotify Account Data/YourLibrary.json': strToU8('{"tracks":[]}') })
    const seen = {}
    for (const [name, bytes] of [['my_spotify_data.zip', spotify], ['songs.csv', strToU8('Song Title,Artists\nNumb,Linkin Park')], ['cut.xlsx', XLSX.subarray(0, 60)]]) {
      const answer = await call('deezer', name, bytes)
      if (answer.ok || answer.error.message !== 'notDeezer') throw new Error(`${name}: notDeezer expected, got ${JSON.stringify(answer)}`)
      seen[name] = answer.error.message
    }
    return seen
  })

  await step('match each song in the catalog', async () => {
    // Main asks the catalog in the background, waiting and asking again while MusicBrainz is busy.
    const started = await session.call('lists.start', { file: { source: file.source, items: file.items }, name: 'Deezer test' })
    const list = await session.waitListChecked(started.id, { timeoutMs: 30 * 60_000 })
    const liked = file.items.filter((i) => i.group === 'liked')
    const seen = {}
    for (const item of liked) {
      const match = list.lines[item.key].check
      seen[item.title] = match.status === 'notFound' || match.status === 'failed' ? match.status : `${match.status}: ${match.title} · ${match.artist}${match.album ? ` · ${match.album}` : ''}`
    }
    for (const item of liked) {
      const match = list.lines[item.key].check
      if (match.status !== 'found' || match.album !== item.album) throw new Error(`${item.title}: want found on ${item.album}; all ${JSON.stringify(seen)}`)
    }
    return seen
  })

  await pace()
  await step('Import screen: Deezer, then the file', async () => {
    await session.tab('import')
    await page.locator('#scroll button.pick').filter({ hasText: 'Deezer' }).click()
    await page.locator('#scroll .import-foot .btn.pri').click()
    await page.locator('[data-testid=file-input]').setInputFiles(opts.file)
    await page.locator('#scroll [role=tab]').first().waitFor({ timeout: 30_000 })
  })
  const shown = await step('checklist settles', async () => {
    await until('all lines matched', () => page.locator('#scroll .note.pending').count().then((n) => n === 0), 10 * 60_000, 1000)
    const tabs = (await page.locator('#scroll [role=tab]').allTextContents()).map((t) => t.trim())
    const rows = {}
    for (const tab of await page.locator('#scroll [role=tab]').all()) {
      await tab.click()
      for (const row of await page.locator('#scroll .list .row').all()) {
        rows[`${(await tab.textContent()).trim()} / ${(await row.locator('.nm').textContent()).trim()}`] = {
          sub: (await row.locator('.sub').allTextContents()).map((s) => s.trim()).join(' | '),
          status: (await row.locator('.st').first().textContent()).trim(),
          ticked: await row.locator('input[type=checkbox]').isChecked()
        }
      }
    }
    if (Object.keys(rows).length < 3) throw new Error(`songs missing from the checklist: ${JSON.stringify({ tabs, rows })}`)
    return { tabs, rows }
  })
  await session.screenshot('checklist')
  await step('every song is a ticked match', async () => {
    const off = Object.entries(shown.rows).filter(([, r]) => !r.ticked || r.status !== 'Found')
    if (off.length) throw new Error(JSON.stringify(off))
  })

  if (!opts['no-download']) {
    await pace()
    await step('download only In the End', async () => {
      for (const tab of await page.locator('#scroll [role=tab]').all()) {
        await tab.click()
        await page.locator('#scroll .import-filters button').filter({ hasText: 'Select none' }).click()
      }
      await page.locator('#scroll [role=tab]').filter({ hasText: 'Liked' }).click()
      // The tick is main's: the box turns on once main has stored it.
      const box = page.getByRole('checkbox', { name: 'Download “In the End”' })
      await box.click()
      await until('In the End ticked', () => box.isChecked(), 30_000, 500)
      await page.locator('#scroll .import-foot .btn.pri').filter({ hasText: 'Download 1' }).click()
      // Auto asks MusicBrainz for the album's songs first; while it drops connections that alone takes minutes.
      const outcome = await sentOutcome('In the End')
      const row = page.locator('#scroll .list .row').filter({ hasText: 'In the End' }).first()
      const shownOutcome = (await row.locator('.acts').textContent()).trim()
      await session.screenshot('in-the-end-sent')
      if (outcome !== 'added') throw new Error(`In the End: ${outcome} (${shownOutcome})`)
      return { outcome, shown: shownOutcome }
    })
    await step('In the End downloaded', async () => {
      const row = await session.waitDownload(/in the end/i)
      if (row.state !== 'done') throw new Error(`In the End ${row.state}`)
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
