// The scripted session of scripts/check-dns-leaks.sh: drives the packaged app through everything
// that looks names up, and prints one EVIDENCE line per activity so the run shows each one worked.
// Runs inside the leak-check namespace only (it starts real downloads, through Mullvad).
// node run.mjs --app <unpacked app binary> --appimage <file> --work <dir>
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { _electron as electron } from 'playwright-core'

const { values: opts } = parseArgs({ options: { app: { type: 'string' }, appimage: { type: 'string' }, work: { type: 'string' } } })
if (!opts.app || !opts.appimage || !opts.work) {
  console.error('usage: node run.mjs --app <binary> --appimage <file> --work <dir>')
  process.exit(2)
}

// Big Buck Bunny (Blender Foundation, CC BY 3.0): legal to share, small enough to stop early.
const MOVIE_QUERY = 'Big Buck Bunny'
const MOVIE_NAME = /big.?buck.?bunny/i
// Sintel (Blender Foundation, CC BY 3.0): the torrent step's second film, for a day when nobody shares the first.
const SECOND_QUERY = 'Sintel'
const SECOND_NAME = /^sintel\b.*2010/i
// A short Creative Commons track (Kevin MacLeod, CC BY 4.0) for the yt-dlp download.
const SONG_QUERY = 'Kevin MacLeod Monkeys Spinning Monkeys'
const SONG_TITLE = /monkeys spinning monkeys/i

const home = join(opts.work, 'home')
const media = join(opts.work, 'media')
for (const dir of [home, join(media, 'movies'), join(media, 'tv'), join(media, 'music')]) mkdirSync(dir, { recursive: true })

const results = []
/** ok: true, false, or PERSON (a step only a person can finish: reported, never fails the run). */
const PERSON = 'person'
const evidence = (activity, verdict, detail) => {
  const ok = verdict === PERSON ? PERSON : Boolean(verdict)
  results.push({ activity, ok, detail })
  console.log(`EVIDENCE ${ok === PERSON ? 'NEEDS A PERSON' : ok ? 'OK  ' : 'FAIL'} ${activity}: ${detail}`)
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
// DNS_LEAK_SKIP=torrent,… : steps (by name prefix) the route cannot carry, e.g. torrents behind an HTTP proxy.
const SKIP = (process.env.DNS_LEAK_SKIP ?? '').split(',').map((s) => s.trim()).filter(Boolean)
const appLog = []

const app = await electron.launch({
  executablePath: opts.app,
  // X11 only: the virtual screen of xvfb-run, never the person's own Wayland desktop.
  args: ['--no-sandbox', '--ozone-platform=x11'],
  env: {
    ...process.env,
    HOME: home,
    XDG_CONFIG_HOME: join(home, '.config'),
    XDG_DATA_HOME: join(home, '.local/share'),
    XDG_CACHE_HOME: join(home, '.cache'),
    // The updater acts as an installed AppImage (the runtime sets this when the AppImage runs).
    APPIMAGE: opts.appimage,
    // Tracker and DHT activity of the torrent helper, for the evidence lines.
    RUST_LOG: 'warn,babidiboo_torrent=debug,librqbit_tracker_comms=trace'
  },
  timeout: 120_000
})
const keep = (stream) => (data) => {
  for (const line of String(data).split('\n')) if (line.trim()) appLog.push(`${stream} ${line}`)
}
app.process().stdout.on('data', keep('out'))
app.process().stderr.on('data', keep('err'))

const win = await app.firstWindow()
await win.waitForLoadState('domcontentloaded')

/** One IPC call as the screens make it; throws the app's error. */
async function call(method, payload = {}) {
  const answer = await win.evaluate(([m, p]) => window.babi.call(m, p), [method, payload])
  if (!answer.ok) throw new Error(`${method}: ${answer.error.code} ${answer.error.message}`)
  return answer.value
}
async function until(what, check, timeoutMs, everyMs = 2000) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`${what}: timed out after ${timeoutMs / 1000} s`)
    await sleep(everyMs)
  }
}
const logLines = (pattern) => appLog.filter((line) => pattern.test(line))
/** Every page and frame seen in the Cloudflare check windows (no query strings). */
const checkPages = new Set()
/** Does what the person does in a shown Cloudflare check window: press the "verify you are human" box. */
async function pressHumanCheck() {
  for (const page of app.windows()) {
    if (page === win) continue
    for (const frame of page.frames()) {
      checkPages.add(frame.url().replace(/[?#].*$/, '').slice(0, 80))
      if (!/challenges\.cloudflare\.com/.test(frame.url())) continue
      const box = await frame.$('input[type=checkbox], label').catch(() => null)
      if (box) await box.click({ timeout: 3000 }).catch(() => {})
      else {
        const element = await frame.frameElement().catch(() => null)
        const where = element && (await element.boundingBox().catch(() => null))
        if (where) await page.mouse.click(where.x + 30, where.y + where.height / 2).catch(() => {})
      }
    }
  }
}

async function step(activity, fn) {
  if (SKIP.some((prefix) => activity.startsWith(prefix))) {
    console.log(`EVIDENCE SKIP ${activity}: skipped (DNS_LEAK_SKIP)`)
    return
  }
  try {
    await fn()
  } catch (error) {
    evidence(activity, false, error instanceof Error ? error.message : String(error))
  }
}

await call('setup.complete', {
  patch: {
    language: 'en',
    downloadMethod: 'torrent',
    folders: { movies: join(media, 'movies'), tv: join(media, 'tv'), music: join(media, 'music') },
    sites: { useRecommended: true }
  }
})

// A failed address that says "trying the next address" is not the outcome yet: wait for a line that
// ends the attempt, a success or a failure with nothing left to try.
const settled = (lines) => lines.some((line) => !/trying the next address/.test(line))

await step('update check over the onion', async () => {
  const status = await until(
    'update check',
    async () => {
      const lines = logLines(/\[builds\] update check: (done|failed)/)
      return settled(lines) ? lines : null
    },
    6 * 60_000,
    3000
  )
  const state = await call('updates.status')
  const overTor = status.some((line) => /update check: done over Tor/.test(line))
  evidence('update check over the onion', overTor && state.state !== 'failed', `${status.join(' | ')} → status ${JSON.stringify(state)}`)
})

await step('recommended sites over the onion', async () => {
  const lines = await until(
    'recommended sites',
    async () => {
      const found = logLines(/\[builds\] recommended sites: (done|failed)/)
      return settled(found) ? found : null
    },
    6 * 60_000,
    3000
  )
  const sites = await call('indexers.recommended')
  const count = Object.values(sites).flat().length
  evidence('recommended sites over the onion', lines.some((l) => /done over Tor/.test(l)), `${lines.join(' | ') || 'no builds log line'}; ${count} entries`)
})

let movie = null
await step('metadata (TMDB search)', async () => {
  const hits = await call('movies.search', { query: MOVIE_QUERY })
  movie = hits.find((h) => MOVIE_NAME.test(h.title)) ?? null
  evidence('metadata (TMDB search)', movie !== null, movie ? `"${movie.title}" (${movie.year}), tmdbId ${movie.tmdbId}, ${hits.length} hits` : `${hits.length} hits, none named ${MOVIE_QUERY}`)
})

await step('poster', async () => {
  if (!movie?.posterUrl) throw new Error('no poster URL from the search')
  // As the screens show it: an <img> on the babi-img: protocol, which main fetches from TMDB.
  const poster = await win.evaluate(
    (url) =>
      new Promise((resolve) => {
        const img = new Image()
        img.onload = () => resolve({ loaded: true, width: img.naturalWidth, height: img.naturalHeight })
        img.onerror = () => resolve({ loaded: false, width: 0, height: 0 })
        img.src = url
      }),
    movie.posterUrl
  )
  evidence('poster', poster.loaded && poster.width > 0, `${movie.posterUrl} → ${poster.loaded ? `${poster.width}×${poster.height} image` : 'did not load'}`)
})

let list = null
await step('indexer searches', async () => {
  if (!movie) throw new Error('no movie to search for')
  const target = { kind: 'movie', tmdbId: movie.tmdbId }
  const checks = []
  const off = await win.evaluateHandle(() => {
    const seen = []
    window.babi.on('cloudflare.check', (e) => seen.push(e))
    return seen
  })
  list = await call('releases.list', { target })
  // 1337x sits behind Cloudflare: its hidden check window must pass before it joins the list.
  for (const site of list.waiting) {
    await until(
      `${site} check`,
      async () => {
        await pressHumanCheck()
        const seen = await off.jsonValue()
        checks.splice(0, checks.length, ...seen)
        return seen.some((e) => e.site === site && e.state !== 'shown')
      },
      180_000,
      5000
    ).catch(() => {})
    const joined = await call('releases.join', { target, site }).catch((error) => ({ error: String(error) }))
    if (joined.list) list = joined.list
    else checks.push({ site, join: joined.error })
  }
  const perSite = {}
  for (const row of list.rows) perSite[row.site] = (perSite[row.site] ?? 0) + 1
  const x1337 = Object.keys(perSite).find((s) => /1337x/i.test(s))
  const publics = Object.keys(perSite).filter((s) => !/1337x/i.test(s))
  // Automation cannot pass a human check: Cloudflare answers "failed" to scripted clicks. When the
  // check window opened on Cloudflare's widget (the app did its part, names included), the step is
  // reported for a person to try by hand instead of failing the run; anything short of that fails.
  const checkShown = checks.some((e) => /1337x/i.test(e.site ?? '') && e.state === 'shown') && [...checkPages].some((p) => /challenges\.cloudflare\.com/.test(p))
  const x1337ok = x1337 ? true : checkShown ? PERSON : false
  evidence('indexer search behind the Cloudflare check (1337x)', x1337ok, `asked ${list.sites.join(', ')}; check events ${JSON.stringify(checks)}; check window loaded ${JSON.stringify([...checkPages])}; 1337x rows ${x1337 ? perSite[x1337] : 0}`)
  evidence('public indexer search', publics.length > 0, `rows per site ${JSON.stringify(perSite)}`)
})

await step('torrent: trackers and DHT', async () => {
  const tried = []
  let id
  const started = Date.now()
  // A dead copy never gets a byte, and the step would fail on the copy rather than on the app.
  // The rows carry only seeder bands (most copies of these films sit in the lowest), so copies are
  // tried in turn, best band first and smallest within it, each given a short while to start.
  const tryCopies = async (found, name) => {
    const rows = (found?.rows ?? []).filter((r) => r.source === 'torrent' && name.test(r.rawName) && r.sizeBytes)
    rows.sort((a, b) => b.trustPips - a.trustPips || a.sizeBytes - b.sizeBytes)
    for (const pick of rows.slice(0, 4)) {
      const outcome = await call('grab.pick', { target: found.target, releaseId: pick.id, vpnAccepted: true })
      if (outcome.status !== 'queued') throw new Error(`grab.pick answered ${JSON.stringify(outcome)}`)
      id = outcome.downloadIds[0]
      const got = await until(
        'torrent bytes',
        async () => {
          const r = (await call('downloads.list')).find((d) => d.id === id)
          return r && (r.progress > 0 || (r.speed ?? 0) > 0 || r.state === 'failed') ? r : null
        },
        90_000
      ).catch((error) => ({ error: error.message }))
      tried.push(`"${pick.rawName}" (${pick.site}, ${pick.sizeBytes} bytes, trust ${pick.trustPips}/3): ${got.error ?? `state ${got.state}, progress ${got.progress}, speed ${got.speed}`}`)
      if (!got.error && got.state !== 'failed') return got
      await call('downloads.cancel', { id }).catch(() => {})
    }
    return null
  }
  let row = await tryCopies(list, MOVIE_NAME)
  if (!row) {
    tried.push(`no ${MOVIE_QUERY} copy sent data, trying ${SECOND_QUERY}`)
    const second = (await call('movies.search', { query: SECOND_QUERY })).find((h) => h.title === SECOND_QUERY && h.year === '2010')
    if (second) row = await tryCopies(await call('releases.list', { target: { kind: 'movie', tmdbId: second.tmdbId } }), SECOND_NAME)
  }
  // Give the trackers and the DHT a little time to answer, then stop.
  await sleep(20_000)
  if (row) await call('downloads.cancel', { id }).catch(() => {})
  const resolved = logLines(/tracker_comms: resolved/).length
  const announced = logLines(/received announce response|sleeping for .* after calling tracker/).length
  const deadNames = logLines(/error resolving tracker/).length
  const bootstrapErrors = logLines(/error in bootstrap/)
  evidence(
    'torrent: trackers and DHT',
    row !== null && resolved > 0 && announced > 0 && bootstrapErrors.length === 0,
    `${tried.join('; ')}; ${Math.round((Date.now() - started) / 1000)} s in all, then removed; tracker names resolved through the app ${resolved}, tracker answers ${announced}, tracker names that do not exist ${deadNames}; DHT bootstrap errors ${bootstrapErrors.length}${bootstrapErrors.length ? `: ${bootstrapErrors[0]}` : ''}`
  )
})

await step('yt-dlp (one short song)', async () => {
  // MusicBrainz answers 503 under load: the same search again a minute later, three times at most.
  const search = async (left) => {
    try {
      return await call('music.search', { query: SONG_QUERY })
    } catch (e) {
      if (!left || !e.message.includes('SERVICE_BUSY')) throw e
      await sleep(60_000)
      return search(left - 1)
    }
  }
  const found = await search(3)
  const song = found.songs.find((s) => SONG_TITLE.test(s.title))
  if (!song) throw new Error(`no "${SONG_QUERY}" in ${found.songs.length} songs`)
  const outcome = await call('grab.auto', { target: { kind: 'song', recordingId: song.id, albumId: song.albumId } })
  if (outcome.status !== 'queued') throw new Error(`grab.auto answered ${JSON.stringify(outcome)}`)
  const id = outcome.downloadIds[0]
  const row = await until(
    'song download',
    async () => {
      const r = (await call('downloads.list')).find((d) => d.id === id)
      return r && (r.state === 'done' || r.state === 'failed') ? r : null
    },
    6 * 60_000,
    3000
  )
  evidence('yt-dlp (one short song)', row.state === 'done', `"${song.title}" by ${song.artist}: ${row.state}${row.failure ? ` (${row.failure})` : ''} → ${row.destPath}`)
})

await app.close().catch(() => {})
writeFileSync(join(opts.work, 'app.log'), `${appLog.join('\n')}\n`)
const buildsLines = logLines(/\[builds\]/)
console.log(`app log: ${join(opts.work, 'app.log')} (${appLog.length} lines); builds route lines: ${buildsLines.length}`)
for (const line of buildsLines.slice(0, 5)) console.log(`  ${line}`)
for (const r of results.filter((r) => r.ok === PERSON)) console.log(`needs a person (try it by hand in the app): ${r.activity}`)
const failed = results.filter((r) => r.ok === false)
// Read by scripts/release/dns-leak-pool.sh: the address is walled, the app did its part, so another exit may be tried.
if (failed.length === 1 && failed[0].activity.startsWith('yt-dlp') && logLines(/confirm you.re not a bot/).length) console.log('ONLY FAILURE: YouTube refused this exit (bot wall)')
process.exit(results.every((r) => r.ok !== false) ? 0 : 1)
