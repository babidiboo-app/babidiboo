// Driver library of the real-use e2e harness: launches the built app (out/) with a throwaway
// profile in the run folder, seeds the first-run answers, and drives the screens the way a person
// does (Playwright over the Electron DevTools connection). Every step is timed into report.json.
//
// Only runs from scripts/e2e/run.sh: inside scripts/e2e/netns.sh (BABI_E2E_NETNS=1), where the app
// reaches nothing except through the Mullvad namespace, or with BABI_E2E_VPN=0 on the computer's own
// line, AllDebrid only (never a direct torrent). See scripts/e2e/README.md.
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { _electron as electron } from 'playwright-core'

export const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
export const KEY_FILE = join(homedir(), '.config/babidiboo-test/alldebrid.key')
const TABS = ['movies', 'tv', 'music', 'books', 'downloads', 'import', 'settings']
/** Pause between scripted actions: a person's pace, and polite to the sites behind the app. */
const PACE_MS = Number(process.env.BABI_E2E_PACE_MS ?? 3000)

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms))

/** Polls `check` until it returns something truthy; throws `what: timed out` after `timeoutMs`. */
export async function until(what, check, timeoutMs, everyMs = 500) {
  const end = Date.now() + timeoutMs
  for (;;) {
    const value = await check()
    if (value) return value
    if (Date.now() > end) throw new Error(`${what}: timed out after ${Math.round(timeoutMs / 1000)} s`)
    await sleep(everyMs)
  }
}

/**
 * Starts the app with a fresh profile under `runDir` and returns the session. `method`:
 *   'debrid'  AllDebrid with the test key read from ~/.config/babidiboo-test/alldebrid.key;
 *   'torrent' direct torrents (through the namespace, so through Mullvad; refused with BABI_E2E_VPN=0).
 */
export async function startSession({ runDir, method = 'debrid', name = 'scenario' }) {
  const ownLine = process.env.BABI_E2E_VPN === '0'
  if (!ownLine && process.env.BABI_E2E_NETNS !== '1') throw new Error('refusing to start the app outside scripts/e2e/netns.sh (run it with scripts/e2e/run.sh)')
  if (ownLine && method !== 'debrid') throw new Error(`BABI_E2E_VPN=0 runs AllDebrid only, not --method ${method}: direct torrents run only through Mullvad`)
  const home = join(runDir, 'home')
  const media = join(runDir, 'media')
  const shots = join(runDir, 'shots')
  for (const dir of [home, shots, join(media, 'movies'), join(media, 'tv'), join(media, 'music'), join(media, 'books')]) mkdirSync(dir, { recursive: true })
  const report = {
    scenario: name,
    method,
    runDir,
    startedAt: new Date().toISOString(),
    vpn: !ownLine,
    netns: ownLine ? null : readJson(join(runDir, 'netns.json')),
    steps: [],
    consoleErrors: [],
    pageErrors: [],
    httpErrors: [],
    logProblems: [],
    /** Renderer gone, main process gone before finish(), unhandled errors in main: any of them fails the run. */
    crashes: [],
    ok: false
  }
  const stdout = []
  const env = { ...process.env }
  // Only the virtual screen: with WAYLAND_DISPLAY set, Electron would draw on the person's desktop.
  delete env.WAYLAND_DISPLAY
  let app
  let page
  /** The app now running; `closing` is set while finish() or restart() closes it on purpose, so its exit is no crash. */
  let current = { closing: false }
  const keep = (stream) => (data) => {
    for (const line of String(data).split('\n')) if (line.trim()) stdout.push(`${stream} ${line}`)
  }
  /** Starts the app on the run's profile; restart() calls it again with the same folders and environment. */
  const launch = async () => {
    const run = { closing: false }
    current = run
    app = await electron.launch({
      executablePath: join(ROOT, 'node_modules/electron/dist/electron'),
      // basic: no desktop keyring (KWallet, GNOME Keyring) is started on the run's private D-Bus.
      args: ['--no-sandbox', '--ozone-platform=x11', '--password-store=basic', ROOT],
      cwd: runDir,
      env: {
        ...env,
        HOME: home,
        XDG_CONFIG_HOME: join(home, '.config'),
        XDG_DATA_HOME: join(home, '.local/share'),
        XDG_CACHE_HOME: join(home, '.cache'),
        BABIDIBOO_NO_WEB_DOOR: '1',
        // Updates and recommended sites are not tested here: no builds service at all, Tor not started.
        BABIDIBOO_NO_BUILDS: '1'
      },
      timeout: 120_000
    })
    app.process().stdout.on('data', keep('out'))
    app.process().stderr.on('data', keep('err'))
    app.process().on('exit', (code, signal) => {
      if (!run.closing) report.crashes.push({ at: new Date().toISOString(), what: `main process exited (code ${code}, signal ${signal})` })
    })
    page = await app.firstWindow()
    page.on('crash', () => report.crashes.push({ at: new Date().toISOString(), what: 'renderer crashed' }))
    page.on('console', (message) => {
      if (message.type() === 'error') report.consoleErrors.push({ at: new Date().toISOString(), text: message.text().slice(0, 1000) })
    })
    page.on('pageerror', (error) => report.pageErrors.push({ at: new Date().toISOString(), text: String(error).slice(0, 1000) }))
    // What the window failed to load (covers, posters): the URL without its query, and the status.
    page.on('response', (response) => {
      if (response.status() >= 400) report.httpErrors.push({ at: new Date().toISOString(), status: response.status(), url: response.url().replace(/[?#].*$/, '').slice(0, 300) })
    })
    await page.waitForLoadState('domcontentloaded')
  }
  await launch()

  let shotCount = 0
  const session = {
    /** The Playwright objects of the app now running: restart() replaces both. */
    get app() {
      return app
    },
    get page() {
      return page
    },
    report,
    runDir,
    media,

    /** One IPC call as the screens make it; throws the app's error. */
    async call(method, payload = {}) {
      const answer = await page.evaluate(([m, p]) => window.babi.call(m, p), [method, payload])
      if (!answer.ok) throw new Error(`${method}: ${answer.error.code} ${answer.error.message}`)
      return answer.value
    },

    /** Runs `fn` as a timed step; a failure is recorded with a screenshot and rethrown unless `soft`. */
    async step(label, fn, { soft = false } = {}) {
      const started = Date.now()
      const entry = { step: label, ok: false, ms: 0 }
      report.steps.push(entry)
      console.log(`-- ${label}`)
      try {
        const detail = await fn()
        entry.ok = true
        if (detail !== undefined) entry.detail = detail
        return detail
      } catch (error) {
        entry.error = error instanceof Error ? error.message : String(error)
        entry.screenshot = await session.screenshot(`failed-${label}`).catch(() => null)
        if (!soft) throw error
        return undefined
      } finally {
        entry.ms = Date.now() - started
        console.log(`   ${entry.ok ? 'ok' : 'FAILED'} in ${(entry.ms / 1000).toFixed(1)} s${entry.error ? `: ${entry.error}` : ''}${entry.detail ? ` ${JSON.stringify(entry.detail)}` : ''}`)
      }
    },

    async screenshot(label) {
      const file = join(shots, `${String(++shotCount).padStart(2, '0')}-${label.replace(/[^\w.-]+/g, '_').slice(0, 60)}.png`)
      await page.screenshot({ path: file })
      return file
    },

    pace: () => sleep(PACE_MS),

    /**
     * Quits the app and starts it again on the same profile, folders and network, as a person closing and
     * reopening it would. Returns the new window; `session.page` and `session.app` are the new ones from now on.
     */
    async restart() {
      current.closing = true
      await app.close()
      await launch()
      await page.waitForSelector('#menu', { timeout: 60_000 })
      return page
    },

    /** The newest music list main keeps (a pasted link or an imported file), as its summary; null when none. */
    async newestList() {
      const lists = await session.call('lists.all')
      return lists[0] ?? null
    },

    /**
     * Waits until main has asked the catalog about every line of list `id` (none waiting, busy or being looked
     * for); `onList` sees each poll's list. Returns the list.
     */
    async waitListChecked(id, { timeoutMs = 60 * 60_000, everyMs = 5000, onList } = {}) {
      return until(
        `list ${id} checked`,
        async () => {
          const list = await session.call('lists.get', { id })
          onList?.(list)
          return Object.values(list.lines).some((l) => l.check.status === 'waiting' || l.check.status === 'matching') ? null : list
        },
        timeoutMs,
        everyMs
      )
    },

    /** Clicks a menu tab: movies, tv, music, books, downloads, import, settings. */
    async tab(tab) {
      const index = TABS.indexOf(tab)
      if (index < 0) throw new Error(`no tab ${tab}`)
      await page.locator('#menu button.mi').nth(index).click()
    },

    /** Searches on a tab (movies, tv, music, books) and waits for the answer; returns what the screen shows. */
    async search(tab, query, { timeoutMs = 120_000 } = {}) {
      await session.tab(tab)
      const box = page.locator(`#q-${tab}`)
      await box.fill(query)
      await box.press('Enter')
      return session.settle({ timeoutMs, ready: '#scroll .list .row, #scroll article.card, #scroll .empty:not([role=status])' })
    },

    /**
     * Waits until the screen stopped loading: no status line ("Loading…", "Searching…", an artist
     * page still gathering), and either `ready` shows or an error does. Returns { alert, title, rows }.
     */
    async settle({ timeoutMs = 120_000, ready = '#scroll h1.title' } = {}) {
      await sleep(300)
      return until(
        'screen',
        () =>
          page.evaluate((readySel) => {
            const scroll = document.querySelector('#scroll')
            if (!scroll) return null
            const alert = scroll.querySelector('[role=alert]')
            if (alert) return { alert: alert.textContent.trim() }
            // Loading lines only: grab notes and failed-download marks are statuses that stay.
            const loading = [...scroll.querySelectorAll('[role=status]:not(.dl-failed):not(.grab-note)')].some(
              (el) => !el.hidden && el.getClientRects().length > 0 && el.textContent.trim() !== ''
            )
            if (loading) return null
            if (!scroll.querySelector(readySel)) return null
            const title = [...scroll.querySelectorAll('h1.title')].pop()
            return { title: title ? title.textContent.trim() : null, rows: scroll.querySelectorAll('.list .row, article.card').length }
          }, ready),
        timeoutMs
      )
    },

    /** Opens the first result (song, album, artist row or movie/show card) whose name matches `match`. */
    async openResult(match, { timeoutMs = 120_000 } = {}) {
      const pattern = match instanceof RegExp ? match : new RegExp(match, 'i')
      const target = page.locator('#scroll .list .row button:not(.pic), #scroll .list .row, #scroll article.card button.tl').filter({ hasText: pattern }).first()
      await target.click()
      return session.settle({ timeoutMs })
    },

    /** On a song or album page: clicks the artist's name and waits for the artist page (or its error). */
    async openArtist({ timeoutMs = 180_000 } = {}) {
      await page.locator('#scroll .hero .info button.link').first().click()
      return session.settle({ timeoutMs })
    },

    /** Presses the page's Auto download button (the first one in the hero). */
    async autoDownload() {
      await page.locator('#scroll .hero .btns .btn.pri').first().click()
    },

    /** Waits for a download whose title matches `match` to reach one of `states` (done, failed…); `onRow` sees each poll's row. */
    async waitDownload(match, { states = ['done', 'failed'], timeoutMs = 30 * 60_000, onRow } = {}) {
      const pattern = match instanceof RegExp ? match : new RegExp(match, 'i')
      return until(
        `download ${pattern} to be ${states.join('/')}`,
        async () => {
          const rows = await session.call('downloads.list')
          const row = rows.find((r) => pattern.test(r.title))
          if (row) onRow?.(row)
          return row && states.includes(row.state) ? row : null
        },
        timeoutMs,
        onRow ? 1000 : 5000
      )
    },

    /**
     * Checks every file the run downloaded (size, that ffprobe reads it, its tags and whether a cover
     * is embedded), records it in the report, then deletes it: no media outlives a run. Returns the checked files.
     */
    verifyAndDeleteMedia() {
      const checked = []
      for (const file of walk(media)) {
        const entry = { file: file.slice(media.length + 1), bytes: statSync(file).size }
        try {
          const probe = JSON.parse(
            execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=format_name,duration:format_tags:stream=codec_type:stream_disposition=attached_pic', '-of', 'json', file], { encoding: 'utf8' })
          )
          entry.format = probe.format?.format_name ?? null
          entry.seconds = probe.format?.duration ? Math.round(Number(probe.format.duration)) : null
          entry.tags = Object.fromEntries(Object.entries(probe.format?.tags ?? {}).map(([k, v]) => [k.toLowerCase(), v]))
          entry.cover = (probe.streams ?? []).some((s) => s.disposition?.attached_pic === 1)
          entry.readable = true
        } catch (error) {
          entry.readable = false
          entry.error = String(error.stderr ?? error).slice(0, 300)
        }
        rmSync(file, { force: true })
        checked.push(entry)
      }
      report.media = [...(report.media ?? []), ...checked]
      return checked
    },

    /** Lines of the app's main.log (redacted by the app itself). */
    mainLog() {
      const file = findMainLog(home)
      return file ? readFileSync(file, 'utf8').split('\n').filter(Boolean) : []
    },

    /** Closes the app and writes report.json, stdout.log and a copy of main.log. Returns the report. */
    async finish() {
      current.closing = true
      await app.close().catch(() => {})
      // Nothing outlives a run: leftover media is checked and deleted, the run's torrents leave AllDebrid.
      session.verifyAndDeleteMedia()
      report.debridRemoved = await removeDebridTorrents(home).catch((error) => `failed: ${error.message}`)
      const log = session.mainLog()
      writeFileSync(join(runDir, 'main.log'), `${log.join('\n')}\n`)
      writeFileSync(join(runDir, 'stdout.log'), `${stdout.join('\n')}\n`)
      report.logProblems = log.filter((line) => / (WARN|ERROR) /.test(line)).map((line) => line.slice(0, 2000))
      for (const line of [...log, ...stdout]) if (/unhandled|uncaught/i.test(line)) report.crashes.push({ what: line.slice(0, 1000) })
      report.finishedAt = new Date().toISOString()
      report.ok = report.steps.every((s) => s.ok) && report.crashes.length === 0 && report.pageErrors.length === 0
      writeFileSync(join(runDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`)
      console.log(`\nreport: ${join(runDir, 'report.json')}`)
      for (const s of report.steps) console.log(`  ${s.ok ? 'ok    ' : 'FAILED'} ${(s.ms / 1000).toFixed(1).padStart(6)} s  ${s.step}${s.error ? `: ${s.error}` : ''}`)
      console.log(`  main.log WARN/ERROR lines: ${report.logProblems.length}; renderer console errors: ${report.consoleErrors.length}; page errors: ${report.pageErrors.length}; failed loads: ${report.httpErrors.length}; crashes: ${report.crashes.length}`)
      for (const crash of report.crashes) console.log(`  CRASH: ${crash.what}`)
      for (const line of report.logProblems.slice(0, 20)) console.log(`  log: ${line.slice(0, 300)}`)
      return report
    }
  }

  await session.step('first-run setup (seeded)', () => seedProfile(session, method))
  return session
}

/** The first-run wizard's answers, given over IPC as the wizard does, then the window reloads into the app. */
export async function seedProfile(session, method) {
  const { media } = session
  const patch = {
    language: 'en',
    folders: { movies: join(media, 'movies'), tv: join(media, 'tv'), music: join(media, 'music'), books: join(media, 'books') },
    downloadMethod: method === 'torrent' ? 'torrent' : 'debrid',
    sites: { useRecommended: true }
  }
  if (method === 'debrid') {
    patch.debrid = { service: 'alldebrid' }
    if (!existsSync(KEY_FILE)) throw new Error(`no AllDebrid test key at ${KEY_FILE}`)
    // Read here and handed straight to the app: never printed, never in the report.
    const apiKey = readFileSync(KEY_FILE, 'utf8').trim()
    const check = await session.call('debrid.checkKey', { service: 'alldebrid', apiKey })
    if (check && check.ok === false) throw new Error(`AllDebrid key refused: ${check.reason ?? 'unknown'}`)
    await session.call('settings.setSecret', { name: 'debridKey', value: apiKey })
  }
  await session.call('setup.complete', { patch })
  await session.page.reload()
  await session.page.waitForSelector('#menu', { timeout: 60_000 })
  return { downloadMethod: patch.downloadMethod }
}

function findMainLog(home) {
  const config = join(home, '.config')
  if (!existsSync(config)) return null
  for (const dir of readdirSync(config)) {
    const file = join(config, dir, 'logs', 'main.log')
    if (existsSync(file)) return file
  }
  return null
}

/**
 * Deletes every AllDebrid torrent the run's profile added and has not removed itself (the app keeps
 * finished ones on the account for a month). Reads the app's own ledger; the key never leaves this
 * process. Returns how many were removed.
 */
async function removeDebridTorrents(home) {
  const dbFile = join(home, '.config/babidiboo/babidiboo.sqlite')
  if (!existsSync(dbFile) || !existsSync(KEY_FILE)) return 0
  const { DatabaseSync } = await import('node:sqlite')
  const db = new DatabaseSync(dbFile, { readOnly: true })
  const ids = db.prepare("SELECT remote_id FROM debrid_torrents WHERE service = 'alldebrid' AND removed_at IS NULL").all().map((row) => row.remote_id)
  db.close()
  const key = readFileSync(KEY_FILE, 'utf8').trim()
  let removed = 0
  for (const id of ids) {
    const response = await fetch('https://api.alldebrid.com/v4/magnet/delete', {
      method: 'POST',
      headers: { authorization: `Bearer ${key}`, 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'babidiboo-e2e' },
      body: new URLSearchParams({ id }).toString()
    })
    const answer = await response.json().catch(() => null)
    if (answer?.status === 'success' || answer?.error?.code === 'MAGNET_INVALID_ID') removed++
    else throw new Error(`AllDebrid refused to delete torrent ${id}: ${answer?.error?.code ?? response.status}`)
    await sleep(1000)
  }
  return removed
}

/** Every file under `dir`, at any depth. */
function walk(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    return entry.isDirectory() ? walk(path) : entry.isFile() ? [path] : []
  })
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}
