// Video scenario: search → details page → Auto → the copy it picked checked against the target → download
// started → download finished → the file checked (size, ffprobe, not a sample) and deleted. finish() removes
// the run's AllDebrid torrents.
//
//   scripts/e2e/run.sh scripts/e2e/scenarios/video.mjs --kind movie --query "Final Fantasy: The Spirits Within" --match "spirits within"
//   scripts/e2e/run.sh scripts/e2e/scenarios/video.mjs --kind episode --query "Severance" --match "^severance" --season 1 --episode 1
//   scripts/e2e/run.sh scripts/e2e/scenarios/video.mjs --kind season --query "Fleabag" --match "^fleabag" --season 1
//   add --method torrent for the direct route (inside the Mullvad namespace), --quality 2160p for a 4K preference,
//   --max-gb N to refuse a copy bigger than that (default 3: the torrent route's limit), --year YYYY to take the
//   search hit of that year, --until started to stop once bytes flow (a copy too big to fetch whole in a run):
//   the row is cancelled and finish() checks nothing is left behind. --no-match-ok: Auto's "No good match"
//   passes (a resolution few copies have: SPEC never trades it), and the run records what Interactive lists
//   at that resolution, so a person can judge the verdict.
//   --match is tested against the result row's whole text (title, year…): anchor its start only.
//
// The four timed steps a person feels: search results shown, details page shown, download started
// (Auto queued a copy and bytes or the service's own fetch began), download finished.
import { parseArgs } from 'node:util'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    kind: { type: 'string', default: 'movie' },
    query: { type: 'string' },
    match: { type: 'string' },
    season: { type: 'string' },
    episode: { type: 'string' },
    quality: { type: 'string' },
    'max-gb': { type: 'string', default: '3' },
    year: { type: 'string' },
    until: { type: 'string', default: 'finished' },
    'no-match-ok': { type: 'boolean', default: false },
    name: { type: 'string' }
  }
})
if (!opts.query || !opts.match) throw new Error('--query and --match are required')
if (!['finished', 'started'].includes(opts.until)) throw new Error('--until is finished or started')
const kind = opts.kind
const tab = kind === 'movie' ? 'movies' : 'tv'
const match = new RegExp(opts.match, 'i')
const maxBytes = Number(opts['max-gb']) * 1024 ** 3

const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: opts.name ?? `video-${kind}-${opts.method}` })
const { step, pace, report } = session
report.args = { kind, query: opts.query, season: opts.season ?? null, episode: opts.episode ?? null, quality: opts.quality ?? null, year: opts.year ?? null, until: opts.until }

/** What Auto's log line says it picked: [{ name, site, size }], first request first. */
function pickedCopies() {
  const line = session
    .mainLog()
    .filter((l) => /\[grab\] Auto ".*picked "/.test(l))
    .at(-1)
  if (!line) return []
  return [...line.matchAll(/"([^"]+)" from (\S+) \(([^)]+)\)/g)].map((m) => ({ name: m[1], site: m[2], size: m[3] }))
}

/** Why a picked copy is not what was asked for: wrong year, episode or season, a sample, not the quality asked. */
function wrongPick(name, year) {
  const n = name.replace(/[._]/g, ' ')
  const problems = []
  if (/\bsample\b/i.test(n)) problems.push('a sample')
  if (kind === 'movie' && year) {
    const years = [...n.matchAll(/\b(19\d\d|20\d\d)\b/g)].map((m) => Number(m[1]))
    if (years.length > 0 && !years.some((y) => Math.abs(y - Number(year)) <= 1)) problems.push(`year ${years.join('/')}, not ${year}`)
  }
  if (kind !== 'movie') {
    const s = Number(opts.season ?? 1)
    const seasons = [...n.matchAll(/\bS(\d{1,2})(?:E\d{1,3})?\b/gi)].map((m) => Number(m[1]))
    const range = /\bS\d{1,2}\s*-\s*S?\d{1,2}\b/i.test(n) || /\bcomplete\b/i.test(n)
    if (seasons.length > 0 && !range && !seasons.includes(s)) problems.push(`season ${seasons.join('/')}, not ${s}`)
    if (kind === 'episode') {
      const eps = [...n.matchAll(/\bS(\d{1,2})E(\d{1,3})\b/gi)].filter((m) => Number(m[1]) === s).map((m) => Number(m[2]))
      const e = Number(opts.episode ?? 1)
      if (eps.length > 0 && !eps.includes(e)) problems.push(`episode ${eps.join('/')}, not ${e}`)
    }
  }
  if (opts.quality) {
    const want = opts.quality === '2160p' ? /2160p|\b4k\b|\buhd\b/i : new RegExp(`\\b${opts.quality}\\b`, 'i')
    if (!want.test(n)) problems.push(`not ${opts.quality}`)
  }
  return problems
}

let rowId = null
try {
  if (opts.quality)
    await session.call('settings.update', {
      patch: { quality: { video: { mode: 'custom', resolution: { movies: opts.quality, tv: opts.quality } } } }
    })

  await pace()
  await step(`search results shown (${tab} "${opts.query}")`, async () => {
    const seen = await session.search(tab, opts.query)
    if (seen.alert) throw new Error(`search showed: ${seen.alert}`)
    if (!seen.rows) throw new Error('no results')
    return seen
  })
  await pace()
  const details = await step('details page shown', async () => {
    const seen = await session.openResult(match)
    if (seen.alert) throw new Error(`details page showed: ${seen.alert}`)
    return seen
  })
  await session.screenshot('details')

  // The target the page's Auto button would send. The hit list gives the id; the page is open on it.
  // A step, so a missing hit fails the run instead of ending it with every recorded step ok.
  const hit = await step('target found', async () => {
    const hits = await session.call(kind === 'movie' ? 'movies.search' : 'tv.search', { query: opts.query })
    const found = hits.find((h) => match.test(h.title) && (!opts.year || h.year === opts.year))
    if (!found) throw new Error(`no hit matching ${match}${opts.year ? ` from ${opts.year}` : ''} (page showed "${details?.title}")`)
    return found
  })
  const target =
    kind === 'movie'
      ? { kind: 'movie', tmdbId: hit.tmdbId }
      : kind === 'season'
        ? { kind: 'season', tmdbId: hit.tmdbId, season: Number(opts.season ?? 1) }
        : { kind: 'episode', tmdbId: hit.tmdbId, season: Number(opts.season ?? 1), episode: Number(opts.episode ?? 1) }

  await pace()
  const queued = await step('Auto queued a copy', async () => {
    // As the button does: answer its questions the way a person going on would.
    let outcome = await session.call('grab.auto', { target })
    // Several versions found (Extended, Director's Cut, …): the first listed, as a person going on would pick one.
    const version = outcome.status === 'needsVersion' ? outcome.versions[0].version : undefined
    if (version) outcome = await session.call('grab.auto', { target, version })
    if (outcome.status === 'needsConfirm') outcome = await session.call('grab.auto', { target, version, format: outcome.confirmed ? 'confirmed' : 'best' })
    if (outcome.status === 'needsVpnConfirm') outcome = await session.call('grab.auto', { target, version, vpnAccepted: true })
    if (outcome.status === 'needsChoice') outcome = await session.call('grab.auto', { target, version, choice: 'all' })
    if (outcome.status === 'noMatch' && opts['no-match-ok']) return outcome
    if (outcome.status !== 'queued') throw new Error(`Auto answered ${JSON.stringify(outcome)}`)
    return outcome
  })

  if (queued.status === 'noMatch') {
    await pace()
    await step('Interactive lists no copy Auto may take', async () => {
      const list = await session.call('releases.list', { target })
      if (list.bestId !== null) throw new Error(`Auto found nothing, yet Interactive has a best match: ${list.rows.find((r) => r.best)?.rawName}`)
      const wanted = opts.quality === '2160p' ? /^4K/ : new RegExp(`^${opts.quality ?? ''}`)
      const atQuality = list.rows
        .filter((r) => wanted.test(r.qualityLabel))
        .map((r) => ({ name: r.rawName, site: r.site, gb: r.sizeBytes === null ? null : +(r.sizeBytes / 1024 ** 3).toFixed(1), trust: r.trust }))
      return { rows: list.rows.length, atQuality, waiting: list.waiting }
    })
  } else {
    rowId = queued.downloadIds[0]
    const row = async () => (await session.call('downloads.list')).find((r) => r.id === rowId)

    await step('Auto picked the right copy', async () => {
      const picks = pickedCopies()
      if (picks.length === 0) throw new Error('no "[grab] Auto … picked" line in main.log')
      const wrong = picks.map((p) => ({ ...p, problems: wrongPick(p.name, hit.year) })).filter((p) => p.problems.length > 0)
      if (wrong.length > 0) throw new Error(`wrong pick: ${JSON.stringify(wrong)}`)
      return picks
    })

    const release = (await row())?.title
    await step('download started', async () => {
      // Longer than the app's own 20 min "nothing started on the service" limit, times the next copies it then
      // swaps to: a dead copy must end in the app's verdict (failed, or the next copy started), not in this wait.
      const started = await until(
        'the download to start',
        async () => {
          const r = await row()
          if (!r) return null
          if (r.state === 'failed') throw new Error(`failed before starting: ${r.failure}`)
          return r.state === 'done' || r.progress > 0 || r.stage === 'downloading' || r.stage === 'toService' ? r : null
        },
        110 * 60_000,
        2000
      )
      return { title: started.title ?? release, state: started.state, stage: started.stage }
    })
    if (opts.until === 'started') {
      await step('bytes flowing, then cancelled', async () => {
        const flowing = await until(
          'bytes to arrive',
          async () => {
            const r = await row()
            if (r?.state === 'failed') throw new Error(`failed: ${r.failure}`)
            return r?.state === 'done' || (r?.progress ?? 0) > 0 ? r : null
          },
          20 * 60_000,
          2000
        )
        await session.call('downloads.cancel', { id: rowId })
        if (await row()) throw new Error('the row is still listed after cancel')
        rowId = null
        return { progress: flowing.progress, speed: flowing.speed, stage: flowing.stage }
      })
    } else {
      await step('download finished', async () => {
        const done = await until(
          'the download to finish',
          async () => {
            const r = await row()
            if (r?.state === 'failed') throw new Error(`failed: ${r.failure}`)
            return r?.state === 'done' ? r : null
          },
          100 * 60_000,
          5000
        )
        return { destPath: done.destPath }
      })
      await step('file checked and deleted', async () => {
        const files = session.verifyAndDeleteMedia().filter((f) => /\.(mkv|mp4|avi|m4v|webm|ts)$/i.test(f.file))
        if (files.length === 0) throw new Error('no video file in the library')
        const bad = files.filter((f) => !f.readable || f.bytes < 50 * 1024 ** 2 || f.bytes > maxBytes || /\bsample\b/i.test(f.file))
        if (bad.length > 0) throw new Error(`bad files: ${JSON.stringify(bad)}`)
        return files
      })
    }
  }
} catch {
  // Recorded in the report by step().
} finally {
  // The copy Auto chose and every switch it made, from the app's own log.
  report.downloadLog = session
    .mainLog()
    .filter((line) => /\[(downloads|debrid|torrent|grab|indexers|search)\]/.test(line))
    .map((line) => line.slice(0, 600))
  if (rowId !== null) await session.call('downloads.cancel', { id: rowId }).catch(() => {})
  const final = await session.finish()
  process.exitCode = final.ok ? 0 : 1
}
