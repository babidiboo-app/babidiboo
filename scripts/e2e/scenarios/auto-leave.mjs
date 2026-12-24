// Auto, then leave: presses Auto on an album page and goes to another tab at once. Main finishes the
// search on its own; the message bar must then say what happened (download started, nothing found,
// or a question with "Answer now"). When a download started, waits for it, checks every file and
// deletes it. The main.log lines of the YouTube Music stage land in the report.
// --album "search words|album title|song count|artist", default Artie Shaw and His Gramercy Five's
// "Dancing on the Ceiling" (MusicBrainz files it under that credit, not under Artie Shaw alone).
// Run: BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/auto-leave.mjs
import { parseArgs } from 'node:util'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    album: { type: 'string', default: 'artie shaw and his gramercy five|Dancing on the Ceiling|24|Gramercy Five' }
  }
})
const [query, title, count, artist] = opts.album.split('|')
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'auto-leave' })
const { step, pace, page } = session

try {
  await step('album search', () => session.search('music', query))
  await pace()
  // Albums can come after the artists (MusicBrainz answers 503 now and then); else the artist's page lists it.
  // An album row: its name is the title and its line says "<year> · Album" (song rows name their album instead).
  const name = page.locator('.nm button').filter({ hasText: new RegExp(`^\\s*${title}\\s*$`, 'i') })
  const row = () => page.locator('#scroll .list .row').filter({ has: name }).filter({ hasText: /\d{4} · Album/ }).first()
  const listed = await until('album row', async () => (await row().count()) > 0 || null, 20_000, 1000).catch(() => false)
  if (!listed) {
    await step('artist page', () => session.openResult(new RegExp(artist ?? query, 'i'), { timeoutMs: 180_000 }))
    await pace()
    await step('albums of the artist', async () => {
      await page.locator('#scroll button').filter({ hasText: /^\s*Albums\s*$/ }).first().click()
      // The list shows 10 at a time and adds 10 more each time it is scrolled to the end.
      await until(
        'album in the list',
        async () => {
          if ((await row().count()) > 0) return true
          await page.evaluate(() => document.querySelector('#scroll')?.scrollTo(0, 1e9))
          return null
        },
        180_000,
        1500
      )
    })
  }
  await step('album page', async () => {
    await row().locator('.nm button').first().click()
    return session.settle()
  })
  await pace()
  await step('auto, then leave', async () => {
    await session.autoDownload()
    await session.tab('movies')
  })
  const said = await step('message bar says the outcome', () =>
    until(
      'a bar note about the album',
      () =>
        page.evaluate((wanted) => {
          const texts = [...document.querySelectorAll('#dialog, .stampn')].map((el) => el.textContent.trim())
          return texts.find((t) => t.toLowerCase().includes(wanted.toLowerCase())) ?? null
        }, title),
      5 * 60_000,
      1000
    )
  )
  await session.screenshot('bar note')
  await step('YouTube Music stage in main.log', () => session.mainLog().filter((line) => line.includes('[grab] YouTube Music') || line.includes('[grab] Auto')))
  if (!/answer now/i.test(said)) {
    // Every stage the row shows, in order: once bytes flow it must stay on "downloading" until the last tagging.
    const stages = []
    const onRow = (r) => r.state === 'downloading' && r.stage !== stages.at(-1) && stages.push(r.stage)
    const row = await step('album downloaded', () => session.waitDownload(new RegExp(title, 'i'), { timeoutMs: 30 * 60_000, onRow }))
    await step('progress stays on downloading', () => {
      const from = stages.indexOf('downloading')
      const after = stages.slice(from)
      const end = after.findIndex((stage) => stage !== 'downloading')
      const steady = from >= 0 && (end < 0 || after.slice(end).every((stage) => stage === 'preparing' || stage === 'moving'))
      if (!steady) throw new Error(`stages seen: ${stages.join(' → ')}`)
      return stages.join(' → ')
    })
    await step('album complete', () => {
      if (row.state !== 'done') throw new Error(`download ${row.state}`)
      const files = session.verifyAndDeleteMedia()
      const audio = files.filter((f) => f.readable && f.seconds)
      if (audio.length < Number(count)) throw new Error(`${audio.length} of ${count} songs readable`)
      return { files: files.length, readable: audio.length }
    })
  }
} catch {
  // step() recorded it.
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
