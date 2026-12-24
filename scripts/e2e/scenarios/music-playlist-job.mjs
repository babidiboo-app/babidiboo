// A pasted playlist is matched by main in the background, like a person would use it: the link is pasted in
// Music, the person goes elsewhere while the lines are looked for, quits and reopens the app halfway, finds
// the list again under Downloads › Lists, and waits for the "is checked" notice. The report holds how many
// lines were found, close, on YouTube Music, not found or could not be checked, with the titles of those
// not found and those found on YouTube Music. Failed lines are tried again from the list. Then two songs
// are downloaded from it (one from the catalog, one from YouTube Music when there is one) and the
// "is done" notice is waited for.
// --link <url>: the playlist (default: an 80-song Spotify playlist). --no-download: stop once it is checked.
// The whole run can take about an hour (MusicBrainz answers one request a second and drops some): give it
// more than run.sh's default half hour.
// Run: BABI_E2E_TIMEOUT=7200 BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/music-playlist-job.mjs
import { parseArgs } from 'node:util'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    link: { type: 'string', default: 'https://open.spotify.com/playlist/6cQEUDB3rYBxQgU6Lvw6BN' },
    'no-download': { type: 'boolean', default: false }
  }
})
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'music-playlist-job' })
// session.page, never a copy of it: restart() replaces the window.
const { step, pace } = session

const busy = (line) => line.check.status === 'waiting' || line.check.status === 'matching'
/** Lines the catalog was asked about, each line once (a song twice in the playlist is one line). */
const matched = (list) => Object.values(list.lines).filter((l) => !busy(l)).length
const isFound = (check) => check.status === 'found' || check.status === 'close' || check.status === 'ytm'
const SENDING = new Set(['queued', 'sending'])

let listId = null
let listName = ''
const getList = () => session.call('lists.get', { id: listId })

// The notices main pushes; the bar shows one at a time, so the events are kept as well as what was seen.
const notes = []
const listenNotes = () =>
  session.page.evaluate(() => {
    window.e2eNotes = []
    window.babi.on('notes.push', (note) => window.e2eNotes.push(note))
  })
async function takeNotes() {
  const got = await session.page.evaluate(() => window.e2eNotes.splice(0)).catch(() => [])
  notes.push(...got.map((n) => ({ at: new Date().toISOString(), ...n })))
  return notes
}
const noteOf = (key) => notes.find((n) => n.key.startsWith(key) && Number(n.params?.list) === listId)

/** Waits until one of the list's notices (`text` like /is checked:/) is on screen; screenshots it. */
async function seeNotice(text, label) {
  const notice = session.page.locator('#dialog #say, #stamps .stampn p').filter({ hasText: text }).first()
  await notice.waitFor({ timeout: 2 * 60_000 })
  await session.screenshot(label)
  return (await notice.textContent()).trim()
}

/** The Downloads › Lists line of this list; it shows while the list is under way or has something to look at. */
async function listsLine() {
  await session.tab('downloads')
  const section = session.page.locator('#scroll section').filter({ has: session.page.locator('h2.sec', { hasText: /^Lists$/ }) })
  const line = section.locator('li.row button.grow.link').filter({ hasText: `${listName}: ` }).first()
  await line.waitFor({ timeout: 30_000 })
  return line
}

/** Shows the list in Music: the screen remembers it, else it is opened from Downloads. */
async function openList() {
  const heading = session.page.locator('#scroll .import h2.sec').filter({ hasText: listName })
  await session.tab('music')
  if (!(await heading.isVisible().catch(() => false))) await (await listsLine()).click()
  await heading.waitFor({ timeout: 30_000 })
}

/** What the lines say, for the report: counts, and the titles of the lines not found or found on YouTube Music. */
function tally(list) {
  const items = new Map(list.items.map((i) => [i.key, i]))
  const lines = Object.entries(list.lines)
  const said = (key) => `${items.get(key).artist} – ${items.get(key).title}`
  const of = (status) => lines.filter(([, l]) => l.check.status === status)
  return {
    lines: lines.length,
    found: of('found').length,
    close: of('close').length,
    ytm: of('ytm').length,
    notFound: of('notFound').length,
    failed: of('failed').length,
    have: lines.filter(([, l]) => isFound(l.check) && l.check.mark === 'downloaded').length,
    notFoundTitles: of('notFound').map(([key]) => said(key)),
    ytmTitles: of('ytm').map(([key, l]) => `${said(key)} → ${l.check.title} · ${l.check.artist}`)
  }
}

try {
  await listenNotes()
  await pace()
  await step('paste the playlist link in Music', async () => {
    await session.tab('music')
    await session.page.locator('#q-music').fill(opts.link)
    await session.page.locator('#q-music').press('Enter')
  })
  const first = await step('main makes it a list', async () => {
    const list = await until('a playlist list', () => session.newestList().then((l) => (l?.kind === 'playlist' ? l : null)), 3 * 60_000, 1000)
    listId = list.id
    listName = list.name
    await session.page.locator('#scroll .import h2.sec').filter({ hasText: listName }).waitFor({ timeout: 30_000 })
    await session.screenshot('list-matching')
    return { id: list.id, name: list.name, total: list.counts.total, source: list.source }
  })

  await step('a few lines are matched', async () => {
    const list = await until('3 lines matched', () => getList().then((l) => (matched(l) >= Math.min(3, first.total) ? l : null)), 15 * 60_000, 2000)
    return { matched: matched(list), of: Object.keys(list.lines).length }
  })

  await step('matching goes on with the screen closed', async () => {
    await session.tab('movies')
    const before = matched(await getList())
    const total = Object.keys((await getList()).lines).length
    if (before === total) return { before, after: before, total, note: 'all lines were matched already' }
    const list = await until('more lines matched away from Music', () => getList().then((l) => (matched(l) > before ? l : null)), 20 * 60_000, 3000)
    return { before, after: matched(list), total }
  })

  await step('a restart halfway keeps the list and goes on', async () => {
    const list = await getList()
    const before = matched(list)
    const total = Object.keys(list.lines).length
    if (before === total) return { before, total, note: 'all lines were matched before the restart' }
    await takeNotes()
    await session.restart()
    await listenNotes()
    const back = await session.call('lists.get', { id: listId })
    const right = matched(back)
    if (right < before) throw new Error(`${right} lines matched after the restart, ${before} before`)
    if (right === total) return { before, afterRestart: right, total }
    const later = await until('more lines matched after the restart', () => getList().then((l) => (matched(l) > right ? l : null)), 20 * 60_000, 3000)
    return { before, afterRestart: right, later: matched(later), total }
  })

  await step(
    'Downloads › Lists shows it and opens it',
    async () => {
      const line = await listsLine()
      const text = (await line.textContent()).trim()
      await session.screenshot('downloads-lists')
      await line.click()
      await session.page.locator('#scroll .import h2.sec').filter({ hasText: listName }).waitFor({ timeout: 30_000 })
      return { line: text, matchedNow: matched(await getList()) }
    },
    { soft: true }
  )

  let shown = 0
  const checked = await step('every line is checked', async () => {
    const list = await session.waitListChecked(listId, {
      timeoutMs: 60 * 60_000,
      onList: (l) => {
        const n = matched(l)
        if (n === shown) return
        shown = n
        console.log(`   ${n} of ${Object.keys(l.lines).length} lines checked`)
      }
    })
    await takeNotes()
    await openList().catch(() => {})
    await session.screenshot('list-checked')
    return tally(list)
  })

  if (checked.failed > 0) {
    await step(
      'the failed lines are tried again',
      async () => {
        await openList()
        await session.page.locator('#scroll p.list-filters button').filter({ hasText: 'Try the failed ones again' }).click()
        await until('the failed lines asked again', () => getList().then((l) => Object.values(l.lines).some((x) => busy(x) || x.check.status !== 'failed')), 60_000, 1000)
        const list = await session.waitListChecked(listId, { timeoutMs: 30 * 60_000 })
        const after = tally(list)
        return { before: { failed: checked.failed, found: checked.found, close: checked.close, ytm: checked.ytm, notFound: checked.notFound }, after }
      },
      { soft: true }
    )
  }

  await step(
    'the "is checked" notice',
    async () => {
      await until('the checked notice was sent', () => takeNotes().then(() => noteOf('import:listChecked')), 2 * 60_000, 1000)
      const seen = await seeNotice(/is checked:/, 'notice-checked').catch((error) => `not seen on screen: ${error.message}`)
      return { note: noteOf('import:listChecked'), seen }
    },
    { soft: true }
  )

  if (!opts['no-download']) {
    const list = await getList()
    const fresh = Object.entries(list.lines).filter(([, l]) => isFound(l.check) && l.check.mark !== 'downloaded' && l.outcome === null)
    const picks = [fresh.find(([, l]) => l.check.status === 'found' || l.check.status === 'close'), fresh.find(([, l]) => l.check.status === 'ytm')].filter(Boolean)
    const keys = picks.map(([key]) => key)
    const titles = picks.map(([, l]) => l.check.title)

    await pace()
    await step('tick two songs and download them', async () => {
      if (!picks.length) throw new Error('no found line to download')
      await openList()
      await session.page.locator('#scroll .import-filters button').filter({ hasText: 'Select none' }).click()
      await until('nothing ticked', () => getList().then((l) => Object.values(l.lines).every((x) => !x.ticked)), 30_000, 500)
      // The tick is main's: the box turns on once main has stored it.
      for (const title of titles) await session.page.getByRole('checkbox', { name: `Download “${title}”` }).first().click()
      await until('the two ticked', () => getList().then((l) => Object.values(l.lines).filter((x) => x.ticked).length === keys.length), 30_000, 500)
      const button = session.page.locator('#scroll .import-foot .btn.pri')
      const label = (await button.textContent()).trim()
      if (!label.startsWith(`Download ${keys.length} `)) throw new Error(`the button says "${label}"`)
      await button.click()
      return { label, songs: picks.map(([, l]) => `${l.check.status}: ${l.check.title} · ${l.check.artist}`) }
    })
    await step('both downloaded', async () => {
      // Auto asks MusicBrainz for the album's songs first; while it drops connections that alone takes minutes.
      const done = await until(
        'both songs downloaded',
        () =>
          getList().then((l) => {
            const lines = keys.map((key) => l.lines[key])
            const over = lines.every((x) => x.outcome !== null && !SENDING.has(x.outcome) && (x.outcome !== 'added' || (x.downloads.length > 0 && x.downloads.every((d) => d.state !== 'going'))))
            return over ? lines : null
          }),
        40 * 60_000,
        5000
      )
      await session.tab('downloads')
      await session.screenshot('downloads')
      const outcomes = done.map((x, n) => ({ title: titles[n], outcome: x.outcome, downloads: x.downloads.map((d) => d.state) }))
      const off = outcomes.filter((o) => o.outcome !== 'added' || o.downloads.some((d) => d !== 'done'))
      if (off.length) throw new Error(`not downloaded: ${JSON.stringify(off)}`)
      return outcomes
    })
    await step('check and delete the files', () => session.verifyAndDeleteMedia())
    await step(
      'the "is done" notice',
      async () => {
        await until('the done notice was sent', () => takeNotes().then(() => noteOf('import:listDone')), 2 * 60_000, 1000)
        const seen = await seeNotice(/is done:/, 'notice-done').catch((error) => `not seen on screen: ${error.message}`)
        return { note: noteOf('import:listDone'), seen }
      },
      { soft: true }
    )
  }
} catch {
  // Recorded in the report by step().
} finally {
  await takeNotes()
  session.report.notes = notes
  const report = await session.finish()
  process.exitCode = report.ok ? 0 : 1
}
