// Import from another service, end to end: a CSV and a Spotify-shaped zip are read by main, the CSV becomes a
// list main matches to the music catalog line by line, then the Import screen is driven like a person (Any other service → the
// CSV → the checklist) and one ticked song is sent to Auto and downloaded.
// The lines: Numb (found), In the End (found), "Somewhere I Belongg" (close), a song that does not exist
// (not found), and the album Reanimation (found).
// --no-download: stop at the checklist.
// Run: BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/music-import.mjs
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { strToU8, zipSync } from 'fflate'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    'no-download': { type: 'boolean', default: false }
  }
})
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'music-import' })
const { step, pace, page } = session

const CSV = [
  'Artist,Title,Album,Playlist',
  'Linkin Park,Numb,Meteora,Linkin Park test',
  'Linkin Park,In the End,Hybrid Theory,Linkin Park test',
  'Linkin Park,Somewhere I Belongg,Meteora,Linkin Park test',
  'Linkin Park,Zzyzx Glass Teapot Overture,,Linkin Park test',
  'Linkin Park,,Reanimation,'
].join('\n')
const EXPECTED = {
  Numb: ['found'],
  'In the End': ['found'],
  'Somewhere I Belongg': ['close'],
  'Zzyzx Glass Teapot Overture': ['notFound'],
  Reanimation: ['found', 'close']
}
const SPOTIFY = zipSync({
  'Spotify Account Data/YourLibrary.json': strToU8(
    JSON.stringify({
      tracks: [{ artist: 'Linkin Park', album: 'Meteora', track: 'Numb', uri: 'spotify:track:x' }],
      albums: [{ artist: 'Linkin Park', album: 'Hybrid Theory', uri: 'spotify:album:x' }]
    })
  ),
  'Spotify Account Data/Playlist1.json': strToU8(
    JSON.stringify({
      playlists: [
        { name: 'Linkin Park test', items: [{ track: { trackName: 'In the End', artistName: 'Linkin Park', albumName: 'Hybrid Theory', trackUri: 'spotify:track:y' } }] }
      ]
    })
  ),
  'Spotify Account Data/StreamingHistory_music_0.json': strToU8('[]')
})

/** import.read as the screen calls it: the file's bytes as a Uint8Array. */
const read = (source, name, bytes) =>
  page
    .evaluate(([s, n, b]) => window.babi.call('import.read', { source: s, name: n, bytes: new Uint8Array(b) }), [source, name, [...bytes]])
    .then((answer) => {
      if (!answer.ok) throw new Error(`import.read: ${answer.error.code} ${answer.error.message}`)
      return answer.value
    })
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
  const csv = await step('read the CSV', async () => {
    const file = await read('csv', 'linkin-park.csv', new TextEncoder().encode(CSV))
    if (file.items.length !== 5) throw new Error(`5 lines expected: ${summary(file).join('; ')}`)
    return file
  })
  await step('read the Spotify zip', async () => {
    const file = await read('spotify', 'my_spotify_data.zip', SPOTIFY)
    const groups = file.items.map((i) => i.group).join(',')
    if (groups !== 'albums,liked,playlist') throw new Error(`albums, liked, playlist expected: ${summary(file).join('; ')}`)
    return summary(file)
  })
  await step('a wrong file is refused with a reason', async () => {
    const answer = await page.evaluate(() => window.babi.call('import.read', { source: 'spotify', name: 'x.zip', bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2]) }))
    if (answer.ok || answer.error.message !== 'badZip') throw new Error(`badZip expected: ${JSON.stringify(answer)}`)
    return answer.error
  })

  await step('match each line in the catalog', async () => {
    // Main asks the catalog in the background, waiting and asking again while MusicBrainz is busy.
    const started = await session.call('lists.start', { file: { source: csv.source, items: csv.items }, name: 'Linkin Park test' })
    const list = await session.waitListChecked(started.id, { timeoutMs: 30 * 60_000 })
    const seen = {}
    for (const item of csv.items) {
      const match = list.lines[item.key].check
      seen[item.title] = match.status === 'notFound' || match.status === 'failed' ? match.status : `${match.status}: ${match.title} · ${match.artist}${match.album ? ` · ${match.album}` : ''}`
    }
    for (const item of csv.items) {
      const status = list.lines[item.key].check.status
      if (!EXPECTED[item.title].includes(status)) throw new Error(`${item.title}: ${status} (want ${EXPECTED[item.title].join('/')}); all ${JSON.stringify(seen)}`)
    }
    // Named on Hybrid Theory in the file: not one of its many live takes or compilations.
    if (!seen['In the End'].endsWith('· Hybrid Theory')) throw new Error(`In the End not from Hybrid Theory: ${JSON.stringify(seen)}`)
    return seen
  })

  await pace()
  const csvPath = join(session.runDir, 'linkin-park.csv')
  writeFileSync(csvPath, CSV)
  await step('Import screen: Any other service, then the file', async () => {
    await session.tab('import')
    await page.locator('#scroll button.pick').filter({ hasText: 'Any other service' }).click()
    await page.locator('#scroll .import-foot .btn.pri').click()
    await page.locator('[data-testid=file-input]').setInputFiles(csvPath)
    await page.locator('#scroll [role=tab]').first().waitFor({ timeout: 30_000 })
  })
  await session.screenshot('checklist-matching')
  const shown = await step('checklist settles', async () => {
    await until('all lines matched', () => page.locator('#scroll .note.pending').count().then((n) => n === 0), 10 * 60_000, 1000)
    const tabs = await page.locator('#scroll [role=tab]').allTextContents()
    const sum = await page.locator('#scroll .import-sum').textContent()
    const rows = {}
    for (const tab of await page.locator('#scroll [role=tab]').all()) {
      await tab.click()
      for (const row of await page.locator('#scroll .list .row').all()) {
        rows[(await row.locator('.nm').textContent()).trim()] = {
          sub: (await row.locator('.sub').allTextContents()).map((s) => s.trim()).join(' | '),
          status: (await row.locator('.st').first().textContent()).trim(),
          ticked: await row.locator('input[type=checkbox]').isChecked()
        }
      }
    }
    return { tabs, sum, rows }
  })
  await session.screenshot('checklist')
  const close = Object.values(shown.rows).find((r) => r.status === 'Close match')
  await step('the close match is ticked and says what the file said', async () => {
    if (!close?.ticked || !close.sub.includes('Somewhere I Belongg')) throw new Error(JSON.stringify(shown.rows))
    return close
  })

  if (!opts['no-download']) {
    await pace()
    await step('download only Numb', async () => {
      for (const tab of await page.locator('#scroll [role=tab]').all()) {
        await tab.click()
        await page.locator('#scroll .import-filters button').filter({ hasText: 'Select none' }).click()
      }
      await page.locator('#scroll [role=tab]').filter({ hasText: 'Playlists' }).click()
      // The tick is main's: the box turns on once main has stored it.
      const box = page.getByRole('checkbox', { name: 'Download “Numb”' })
      await box.click()
      await until('Numb ticked', () => box.isChecked(), 30_000, 500)
      await page.locator('#scroll .import-foot .btn.pri').filter({ hasText: 'Download 1' }).click()
      // Auto asks MusicBrainz for the album's songs first; while it drops connections that alone takes minutes.
      const outcome = await sentOutcome('Numb')
      const row = page.locator('#scroll .list .row').filter({ hasText: 'Numb' })
      const shownOutcome = (await row.locator('.acts').textContent()).trim()
      await session.screenshot('numb-sent')
      if (outcome !== 'added') throw new Error(`Numb: ${outcome} (${shownOutcome})`)
      return { outcome, shown: shownOutcome }
    })
    await step('Numb downloaded', async () => {
      const row = await session.waitDownload(/numb/i)
      if (row.state !== 'done') throw new Error(`Numb ${row.state}`)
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
