// Screenshots for the public README and guides, with well-known titles. The Downloads picture starts a few
// popular films and cancels them once it is taken. A screen that does not settle is recorded
// and the run goes on to the next one. Settings is left out: its folder boxes show the computer's own paths.
// Run: scripts/e2e/run.sh scripts/e2e/scenarios/readme-shots.mjs
import { parseArgs } from 'node:util'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({ options: { 'run-dir': { type: 'string' }, method: { type: 'string', default: 'debrid' } } })
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'readme-shots' })
const queued = []

/** Waits for the pictures in view, then takes the screenshot. */
async function shot(label) {
  await session.page
    .waitForFunction(() => [...document.querySelectorAll('#scroll img')].every((img) => img.complete), null, { timeout: 30_000 })
    .catch(() => {})
  await session.page.mouse.move(2, 2)
  await session.pace()
  await session.screenshot(label)
}

const show = (label, open) =>
  session.step(
    label,
    async () => {
      await session.pace()
      const seen = await open()
      await shot(label)
      if (seen?.alert) throw new Error(`screen showed: ${seen.alert}`)
      return seen
    },
    { soft: true }
  )

/** Starts a film the way the Auto button does, taking the first answer to each question. */
async function start(query, year) {
  await session.pace()
  const hit = (await session.call('movies.search', { query })).find((h) => h.title.toLowerCase() === query.toLowerCase() && h.year === year)
  if (!hit) throw new Error(`no film "${query}" from ${year}`)
  const target = { kind: 'movie', tmdbId: hit.tmdbId }
  let outcome = await session.call('grab.auto', { target })
  const version = outcome.status === 'needsVersion' ? outcome.versions[0].version : undefined
  if (version) outcome = await session.call('grab.auto', { target, version })
  if (outcome.status === 'needsConfirm') outcome = await session.call('grab.auto', { target, version, format: outcome.confirmed ? 'confirmed' : 'best' })
  if (outcome.status !== 'queued') throw new Error(`Auto answered ${JSON.stringify(outcome)}`)
  queued.push(...outcome.downloadIds)
  return outcome.downloadIds
}

try {
  await show('movie-page', async () => {
    await session.search('movies', 'Dune: Part Two')
    return session.openResult(/^dune: part two/i)
  })
  await show('music-artist', async () => {
    await session.search('music', 'Taylor Swift')
    // A song called "Taylor Swift" can rank first; the artist row is taken from the Artists section.
    await session.page
      .locator('#scroll section')
      .filter({ has: session.page.locator('h2.sec', { hasText: /^artists$/i }) })
      .locator('.list .row button:not(.pic), .list .row')
      .filter({ hasText: /^taylor swift/i })
      .first()
      .click()
    const seen = await session.settle({ timeoutMs: 120_000 })
    // A big artist's songs keep arriving for a while, under a notice; the picture waits for the full list.
    await session.page
      .waitForFunction(() => !document.querySelector('#scroll')?.innerText.includes('Still gathering songs'), null, { timeout: 180_000 })
      .catch(() => {})
    return seen
  })
  await show('tv-page', async () => {
    await session.search('tv', 'Game of Thrones')
    return session.openResult(/^game of thrones/i)
  })
  await show('import', () => session.tab('import'))
  for (const [query, year] of [['Dune: Part Two', '2024'], ['Oppenheimer', '2023'], ['Interstellar', '2014'], ['Gladiator II', '2024'], ['Wicked', '2024']])
    await session.step(`start ${query}`, () => start(query, year), { soft: true })
  await session.tab('downloads')
  await session.step('downloads', async () => {
    const rows = async () => (await session.call('downloads.list')).filter((r) => queued.includes(r.id))
    let n = 0
    await until(
      'the downloads to finish or fail',
      async () => {
        const now = await rows()
        // Several pictures along the way: the best one is picked by eye.
        if (n < 12 && now.some((r) => r.state === 'downloading' && r.progress > 0)) await session.screenshot(`downloads-${++n}`)
        return n >= 12 || now.every((r) => ['done', 'failed'].includes(r.state))
      },
      6 * 60_000,
      5000
    )
    await session.screenshot('downloads-end')
    return (await rows()).map(({ title, state, stage, progress }) => ({ title, state, stage, progress }))
  }, { soft: true })
} finally {
  for (const id of queued) await session.call('downloads.cancel', { id }).catch(() => {})
  const report = await session.finish()
  process.exitCode = report.ok ? 0 : 1
}
