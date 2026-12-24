// Smoke scenario: proves the harness end to end without downloading anything.
//   music: "linkin park numb" → the song Numb → its artist's page (a user's "something went wrong");
//   movies: "Final Fantasy: The Spirits Within" → its details page.
// The artist page's outcome (loaded, or the error it shows) is recorded either way; the run fails
// only when a screen never settles. Run: scripts/e2e/run.sh scripts/e2e/scenarios/smoke.mjs
import { parseArgs } from 'node:util'
import { startSession } from '../lib.mjs'

const { values: opts } = parseArgs({ options: { 'run-dir': { type: 'string' }, method: { type: 'string', default: 'debrid' } } })
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'smoke' })
const { step, pace } = session

try {
  await pace()
  await step('music search "linkin park numb"', async () => {
    const seen = await session.search('music', 'linkin park numb')
    if (seen.alert) throw new Error(`search showed: ${seen.alert}`)
    return seen
  })
  await session.screenshot('music-results')
  await pace()
  await step('open song "Numb"', async () => {
    const seen = await session.openResult(/^numb$/i)
    if (seen.alert) throw new Error(`song page showed: ${seen.alert}`)
    return seen
  })
  await session.screenshot('song')
  await pace()
  await step('open the artist from the song page', async () => {
    const seen = await session.openArtist()
    await session.screenshot(seen.alert ? 'artist-error' : 'artist')
    return seen.alert ? { outcome: 'error shown', alert: seen.alert } : { outcome: 'loaded', ...seen }
  })
  await pace()
  await step('movie search "Final Fantasy: The Spirits Within"', async () => {
    const seen = await session.search('movies', 'Final Fantasy: The Spirits Within')
    if (seen.alert) throw new Error(`search showed: ${seen.alert}`)
    return seen
  })
  await pace()
  await step('open the movie details', async () => {
    const seen = await session.openResult(/spirits within/i)
    if (seen.alert) throw new Error(`details page showed: ${seen.alert}`)
    return seen
  })
  await session.screenshot('movie')
} catch {
  // Recorded in the report by step().
} finally {
  const report = await session.finish()
  process.exitCode = report.ok ? 0 : 1
}
