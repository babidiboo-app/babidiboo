// Search timing scenario: movie or TV searches and the first hit's details page, timed, with every
// request the app sends to TMDB listed (host, path, start, time to answer). Nothing is downloaded.
//
//   scripts/e2e/run.sh scripts/e2e/scenarios/search-timing.mjs --query "Amélie" --query "Parasite" --query "Inception"
//   add --kind tv for show searches, --language fr to run the app in French.
//
// Per query it records: when the results showed, the first card's poster then and once it stopped
// changing (an original-language poster may arrive after the results), and the details page's time.
// A fresh profile per run: run it several times for several samples (the app caches TMDB answers).
import { parseArgs } from 'node:util'
import { startSession } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    kind: { type: 'string', default: 'movie' },
    query: { type: 'string', multiple: true },
    language: { type: 'string', default: 'en' },
    name: { type: 'string' }
  }
})
if (!opts.query?.length) throw new Error('--query is required (repeat it for several searches)')
const tab = opts.kind === 'movie' ? 'movies' : 'tv'

const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: opts.name ?? `search-timing-${opts.kind}` })
const { step, pace, page, app, report } = session
report.args = { kind: opts.kind, queries: opts.query, language: opts.language }

/** Main-process requests to TMDB (API and pictures): host, path (no query, so no key), start, ms to the answer. */
async function watchTmdb() {
  await app.evaluate(() => {
    const seen = []
    const original = globalThis.fetch
    globalThis.__babiTmdb = seen
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' || input instanceof URL ? String(input) : input.url)
      if (!url.host.endsWith('themoviedb.org') && !url.host.endsWith('tmdb.org')) return original(input, init)
      const entry = { host: url.host, path: url.pathname, at: Date.now(), ms: null, status: null }
      seen.push(entry)
      try {
        const res = await original(input, init)
        entry.status = res.status
        return res
      } finally {
        entry.ms = Date.now() - entry.at
      }
    }
  })
}

const tmdbSince = (from) => app.evaluate((_, since) => globalThis.__babiTmdb.filter((e) => e.at >= since), from)

const CARD_POSTER = '#scroll article.card .cv img'
const PAGE_POSTER = '#scroll .hero .cv img'

/** The poster address under `selector` (first match), or null while there is none. */
const posterAt = (selector) => page.evaluate((sel) => document.querySelector(sel)?.getAttribute('src') ?? null, selector)

/** Waits until the poster under `selector` has not changed for `quietMs` (the original-language asks for a
 * whole page of cards take a few seconds); returns it and when it last changed. */
async function settledPoster(selector, start, quietMs = 8000, timeoutMs = 30_000) {
  let last = await posterAt(selector)
  let changedAt = Date.now()
  const end = Date.now() + timeoutMs
  while (Date.now() < end && Date.now() - changedAt < quietMs) {
    await new Promise((r) => setTimeout(r, 200))
    const now = await posterAt(selector)
    if (now !== last) {
      last = now
      changedAt = Date.now()
    }
  }
  return { poster: last, ms: changedAt - start }
}

try {
  await watchTmdb()
  if (opts.language !== 'en') {
    await session.call('settings.update', { patch: { language: opts.language } })
    await page.reload()
    await page.waitForSelector('#menu', { timeout: 60_000 })
  }
  report.searches = []
  for (const query of opts.query) {
    await pace()
    const start = Date.now()
    const shown = await step(`search results shown (${tab} "${query}")`, async () => {
      const seen = await session.search(tab, query)
      if (seen.alert) throw new Error(`search showed: ${seen.alert}`)
      const firstHit = await page.evaluate(() => document.querySelector('#scroll article.card button.tl')?.textContent.trim() ?? null)
      return { ...seen, firstHit, poster: await posterAt(CARD_POSTER) }
    })
    const shownMs = Date.now() - start
    const final = await settledPoster(CARD_POSTER, start)
    const searchRequests = await tmdbSince(start)
    await session.screenshot(`results-${query}`)
    await pace()
    const opened = Date.now()
    const details = await step(`details page shown ("${query}" first hit)`, async () => {
      await page.locator('#scroll article.card button.tl').first().click()
      const seen = await session.settle()
      if (seen.alert) throw new Error(`details page showed: ${seen.alert}`)
      return { ...seen, poster: await posterAt(PAGE_POSTER) }
    })
    const detailsMs = Date.now() - opened
    const detailsFinal = await settledPoster(PAGE_POSTER, opened)
    const detailsRequests = await tmdbSince(opened)
    report.searches.push({
      query,
      shownMs,
      firstHit: shown.firstHit,
      posterAtShown: shown.poster,
      posterFinal: final.poster,
      posterFinalMs: final.ms,
      detailsMs,
      detailsTitle: details.title,
      detailsPosterAtShown: details.poster,
      detailsPosterFinal: detailsFinal.poster,
      searchRequests: searchRequests.map((e) => ({ ...e, at: e.at - start })),
      detailsRequests: detailsRequests.map((e) => ({ ...e, at: e.at - opened }))
    })
    console.log(
      `   ${query}: results ${(shownMs / 1000).toFixed(1)} s, first poster final ${(final.ms / 1000).toFixed(1)} s, ` +
        `${searchRequests.length} TMDB requests; details ${(detailsMs / 1000).toFixed(1)} s, ${detailsRequests.length} requests`
    )
  }
} catch {
  // step() recorded it.
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
