// Music scenario: searches, song, album and artist pages the way people use them, over several
// artists with known traps (huge discographies, non-Latin names, an alias-only name, same-name
// artists, ListenBrainz refusals). Each artist page records two times: first shown (name and
// popular songs on screen) and fully gathered (no "still gathering" line left). Any error the
// screen shows fails the step.
// It starts with two navigation tours (search → song → artist → back → album → song → back → back →
// another artist → album → back), one at a person's pace (2-4 s between clicks), one clicking on as
// soon as something shows: each step records when it was clicked and how long until its first
// useful content was on screen; scripts/e2e/music-overhead.mjs compares that with the requests the
// page waited on (BABIDIBOO_MUSIC_TRACE=1).
// Optional downloads: --download (one song and one short album; files checked with ffprobe, tags and
// cover, then deleted). --only nav: the tours alone. --only album with --album "rihanna anti|anti|16":
// Auto-downloads that one album (search words | album title | song count) and checks every file.
// Run: BABIDIBOO_MUSIC_TRACE=1 scripts/e2e/run.sh scripts/e2e/scenarios/music.mjs [--download] [--only nav]
import { parseArgs } from 'node:util'
import { sleep, startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    download: { type: 'boolean', default: false },
    only: { type: 'string' },
    album: { type: 'string' }
  }
})
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: `music${opts.only ? `-${opts.only}` : ''}${opts.download ? '+download' : ''}` })
const { step, pace, page } = session

const clean = (seen, what) => {
  if (seen.alert) throw new Error(`${what} showed: ${seen.alert}`)
  return seen
}

/**
 * Fails when a cover box still shows "..." over a picture the browser has finished (the stuck
 * placeholder Discovery's song page had). A load event in flight gets 2 s to land.
 */
const noStuckCovers = (what) =>
  until(
    `${what}: covers`,
    () =>
      page.evaluate(
        () => ![...document.querySelectorAll('#scroll .cv.loading img')].some((img) => img.complete && img.naturalWidth > 1)
      ),
    2_000,
    250
  ).catch(async () => {
    const stuck = await page.evaluate(() =>
      [...document.querySelectorAll('#scroll .cv.loading img')].filter((img) => img.complete && img.naturalWidth > 1).map((img) => img.getAttribute('src'))
    )
    throw new Error(`${what}: ${stuck.length} cover(s) stuck on "...": ${stuck.slice(0, 5).join(', ')}`)
  })

/** The rows of the screen's sections, by heading ("Songs", "Albums", "Artists"). */
const sections = () =>
  page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll('#scroll section')].map((s) => [s.querySelector('h2')?.textContent.trim(), [...s.querySelectorAll('.row .nm button')].map((b) => b.textContent.trim())])
    )
  )

async function search(query, expect) {
  return step(`search "${query}"`, async () => {
    await session.tab('music')
    const box = page.locator('#q-music')
    await box.fill(query)
    await box.press('Enter')
    const asked = Date.now()
    // First rows: a section can show while the others are still on their way.
    await until('first rows', () => page.evaluate(() => document.querySelectorAll('#scroll .list .row').length > 0 || null), 120_000)
    const firstRowsMs = Date.now() - asked
    const seen = clean(await session.settle({ timeoutMs: 120_000, ready: '#scroll .list .row, #scroll .empty:not([role=status])' }), 'search')
    const found = await sections()
    for (const [section, pattern] of Object.entries(expect)) {
      if (!(found[section] ?? []).some((name) => pattern.test(name))) throw new Error(`no ${section} row matching ${pattern}: ${JSON.stringify(found[section] ?? [])}`)
    }
    return { firstRowsMs, rows: seen.rows, ...Object.fromEntries(Object.entries(found).map(([k, v]) => [k, v.slice(0, 3)])) }
  })
}

/** Clicks the first row named `pattern` in a section and waits for the page. */
async function open(section, pattern, label) {
  return step(label, async () => {
    const row = page.locator('#scroll section').filter({ has: page.locator('h2', { hasText: section }) }).locator('.row .nm button').filter({ hasText: pattern }).first()
    const clicked = Date.now()
    await row.click()
    // Shown: the page's title is up (a song page shows before its other albums are in).
    await until('page shown', () => page.evaluate(() => Boolean(document.querySelector('#scroll h1.title')) || null), 120_000)
    const shownMs = Date.now() - clicked
    const seen = clean(await session.settle({ timeoutMs: 120_000 }), label)
    await noStuckCovers(label)
    return { shownMs, ...seen }
  })
}

/** The artist page's name and popular rows are on screen (it may still be gathering). */
const artistShown = (timeoutMs = 180_000) =>
  until(
    'artist page shown',
    () =>
      page.evaluate(() => {
        const scroll = document.querySelector('#scroll')
        const alert = scroll?.querySelector('[role=alert]')
        if (alert) return { alert: alert.textContent.trim() }
        const title = scroll?.querySelector('h1.title')
        const rows = scroll?.querySelectorAll('[role=tabpanel] .row').length ?? 0
        return title && rows > 0 ? { title: title.textContent.trim(), rows } : null
      }),
    timeoutMs,
    250
  )

/** The artist's name on a song or album page (session.openArtist would also wait for the whole page). */
const artistLink = () => page.locator('#scroll .hero .info button.link').first().click()

/** Opens an artist (from a song/album page's artist link, or a search row) and times both stages. */
async function artist(label, click) {
  const started = Date.now()
  await step(`${label}: shown`, async () => {
    await click()
    return clean(await artistShown(), label)
  })
  const shownMs = Date.now() - started
  await step(`${label}: fully gathered`, async () => {
    const seen = clean(await session.settle({ timeoutMs: 600_000 }), label)
    return { ...seen, shownMs, gatheredMs: Date.now() - started }
  })
}

const back = (label) =>
  step(label, async () => {
    await page.locator('#scroll .pad > p > button.btn.sm').first().click()
    const seen = clean(await session.settle({ timeoutMs: 120_000, ready: '#scroll h1.title' }), label)
    await noStuckCovers(label)
    return seen
  })

// ── navigation tours ────────────────────────────────────────────────

/**
 * The first useful content of a page `kind`, once its title (or for a search, a row) matches
 * `expect`; { alert } when the screen shows an error; null while it is not there yet.
 */
const firstContent = (kind, expect) =>
  page.evaluate(
    ([kind, source, flags]) => {
      const scroll = document.querySelector('#scroll')
      if (!scroll) return null
      const alert = scroll.querySelector('[role=alert]')
      if (alert) return { alert: alert.textContent.trim() }
      const pattern = new RegExp(source, flags)
      const names = (selector) => [...scroll.querySelectorAll(selector)].map((el) => el.textContent.trim())
      if (kind.startsWith('search:')) {
        const songs = [...scroll.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent.trim() === kind.slice('search:'.length))
        const found = [...(songs?.querySelectorAll('.row .nm button') ?? [])].some((b) => pattern.test(b.textContent.trim()))
        return found ? { rows: scroll.querySelectorAll('.list .row').length } : null
      }
      if (kind === 'albums tab') return names('[role=tabpanel] .row .nm button').some((name) => pattern.test(name)) ? { rows: scroll.querySelectorAll('[role=tabpanel] .row').length } : null
      const h1 = scroll.querySelector('h1.title')
      // The title holds a kind chip after the name ("Numb Live").
      const title = h1 ? (h1.firstChild?.textContent ?? h1.textContent).trim() : ''
      if (!pattern.test(title)) return null
      if (kind === 'artist') {
        const rows = scroll.querySelectorAll('[role=tabpanel] .row').length
        return rows > 0 ? { title, rows } : null
      }
      if (kind === 'album') {
        const rows = scroll.querySelectorAll('.trk').length
        return rows > 0 ? { title, rows } : null
      }
      return { title }
    },
    [kind, expect.source, expect.flags]
  )

/** Clicks, then times how long until the page's first useful content shows. `at`: when it was clicked. */
const visit = (label, kind, click, expect) =>
  step(label, async () => {
    const at = Date.now()
    await click()
    const seen = await until(`${label}: first content`, () => firstContent(kind, expect), 180_000, 100)
    const firstMs = Date.now() - at
    clean(seen, label)
    await noStuckCovers(label)
    return { kind, at, firstMs, ...seen }
  })

const typeSearch = async (query) => {
  await session.tab('music')
  const box = page.locator('#q-music')
  await box.fill(query)
  await box.press('Enter')
}
const sectionRow = (section, pattern) =>
  page.locator('#scroll section').filter({ has: page.locator('h2', { hasText: section }) }).locator('.row .nm button').filter({ hasText: pattern }).first()
const backLink = () => page.locator('#scroll .pad > p > button.btn.sm').first().click()

/**
 * The bar: search → song → its artist → back → an album of the song → a song of the album →
 * back → back → another artist (searched) → its Albums tab → an album → back to the artist.
 * `pause` runs between clicks.
 */
async function tour(name, pause, t) {
  await visit(`${name}: search "${t.query}"`, 'search:Songs', () => typeSearch(t.query), t.song)
  await pause()
  await visit(`${name}: song`, 'song', () => sectionRow('Songs', t.song).click(), t.song)
  await pause()
  await visit(`${name}: artist from the song`, 'artist', artistLink, t.artist)
  await pause()
  await visit(`${name}: back to the song (revisit)`, 'song', backLink, t.song)
  await pause()
  await visit(`${name}: album from the song`, 'album', () => page.locator('#scroll .strip .tile button.nm').filter({ hasText: t.album }).first().click(), t.album)
  await pause()
  await visit(`${name}: song from the album`, 'song', () => page.locator('#scroll .trk .grow button').filter({ hasText: t.track }).first().click(), t.track)
  await pause()
  await visit(`${name}: back to the album (revisit)`, 'album', backLink, t.album)
  await pause()
  await visit(`${name}: back to the song (revisit)`, 'song', backLink, t.song)
  await pause()
  await visit(`${name}: search "${t.query2}"`, 'search:Artists', () => typeSearch(t.query2), t.artist2)
  await pause()
  await visit(`${name}: another artist`, 'artist', () => sectionRow('Artists', t.artist2).click(), t.artist2)
  await pause()
  await visit(`${name}: its albums tab`, 'albums tab', () => page.locator('#scroll [role=tab]').nth(1).click(), t.album2)
  await pause()
  await visit(`${name}: album from the artist`, 'album', () => page.locator('#scroll [role=tabpanel] .row .nm button').filter({ hasText: t.album2 }).first().click(), t.album2)
  await pause()
  await visit(`${name}: back to the artist (revisit)`, 'artist', backLink, t.artist2)
  // Whatever was left loading must end without an error on screen.
  await step(`${name}: settles without an error`, async () => {
    const seen = clean(await session.settle({ timeoutMs: 600_000 }), name)
    await noStuckCovers(name)
    return seen
  })
}

async function tours() {
  await pace()
  await tour('human', () => sleep(2000 + Math.random() * 2000), {
    query: 'radiohead karma police',
    song: /^karma police$/i,
    artist: /^radiohead$/i,
    album: /^ok computer$/i,
    track: /^lucky$/i,
    query2: 'massive attack',
    artist2: /^massive attack$/i,
    album2: /^mezzanine$/i
  })
  await pace()
  // Clicks on as soon as the page shows something: every page is left before it finished.
  await tour('fast', () => sleep(300 + Math.random() * 300), {
    query: 'portishead glory box',
    song: /^glory box$/i,
    artist: /^portishead$/i,
    album: /^dummy$/i,
    track: /^sour times$/i,
    query2: 'bjork',
    artist2: /^björk$/i,
    album2: /^homogenic$/i
  })
}

async function traps() {
  // A user's report: the song page opened, the band's page said "something went wrong".
  await pace()
  await search('linkin park numb', { Songs: /^numb$/i })
  await pace()
  await open('Songs', /^numb$/i, 'open song "Numb"')
  await pace()
  await artist('Linkin Park from the song', artistLink)
  await pace()
  await step('open album "Meteora" from the artist', async () => {
    await page.locator('#scroll [role=tab]').nth(1).click()
    await page.locator('#scroll [role=tabpanel] .row .nm button').filter({ hasText: /^meteora$/i }).first().click()
    return clean(await session.settle(), 'album')
  })
  await pace()
  await back('back to the artist')
  await pace()
  await back('back to the song')

  // A search while a big artist page is still gathering must not wait behind it.
  await pace()
  await search('the beatles', { Artists: /^the beatles$/i })
  await pace()
  await artist('The Beatles from the search', () => page.locator('#scroll section').filter({ has: page.locator('h2', { hasText: 'Artists' }) }).locator('.row').first().click())
  await pace()

  await search('radiohead ok computer', { Albums: /^ok computer$/i })
  await pace()
  await open('Albums', /^ok computer$/i, 'open album "OK Computer"')
  await pace()
  await artist('Radiohead from the album', artistLink)

  // ListenBrainz refused these artists' top songs (401) before PR #96.
  await pace()
  await search('坂本龍一', { Artists: /sakamoto|坂本/i })
  await pace()
  await artist('坂本龍一 from the search', () => page.locator('#scroll section').filter({ has: page.locator('h2', { hasText: 'Artists' }) }).locator('.row').first().click())
  await pace()
  await search('genesis', { Artists: /^genesis$/i })
  await pace()
  await search('edith piaf la vie en rose', { Songs: /la vie en rose/i })
  await pace()
  await open('Songs', /la vie en rose/i, 'open song "La vie en rose"')
  await pace()
  await artist('Édith Piaf from the song', artistLink)

  // The Korean name is an alias of "BTS" on MusicBrainz.
  await pace()
  await search('방탄소년단', { Artists: /^bts$|방탄소년단/i })
  await pace()
  await search('nirvana smells like teen spirit', { Songs: /smells like teen spirit/i })
  await pace()
  await search('daft punk discovery', { Albums: /^discovery$/i })
  await pace()
  await open('Albums', /^discovery$/i, 'open album "Discovery"')
}

/** Waits for the download named `match` to end; records each stage its row went through and how long. */
async function finished(match, timeoutMs) {
  const stages = []
  const row = await session.waitDownload(match, {
    states: ['done', 'failed'],
    timeoutMs,
    onRow: (r) => {
      const now = `${r.state}${r.stage ? `/${r.stage}` : ''}`
      if (stages.at(-1)?.now !== now) stages.push({ now, at: Date.now() })
    }
  })
  if (row.state !== 'done') throw new Error(`download ${row.state}: ${row.failure ?? ''}`)
  return { state: row.state, stages: stages.map((s, i) => `${s.now} ${Math.round(((stages[i + 1]?.at ?? Date.now()) - s.at) / 1000)} s`) }
}

/** At least `count` audio files, each readable, tagged as `tags` says and with its cover embedded; then deleted. */
function checkFiles(count, tags) {
  const files = session.verifyAndDeleteMedia()
  if (files.length < count) throw new Error(`${files.length} files, ${count} expected: ${JSON.stringify(files)}`)
  for (const file of files) {
    if (!file.readable || !file.seconds) throw new Error(`unreadable: ${JSON.stringify(file)}`)
    if (!file.cover) throw new Error(`no cover in ${file.file}`)
    for (const [tag, pattern] of Object.entries(tags)) if (!pattern.test(file.tags?.[tag] ?? '')) throw new Error(`${file.file}: ${tag} is ${JSON.stringify(file.tags?.[tag])}`)
  }
  return files.map((f) => ({ file: f.file, seconds: f.seconds, title: f.tags.title, track: f.tags.track, cover: f.cover }))
}

async function downloads() {
  await pace()
  await search('daft punk one more time', { Songs: /^one more time$/i })
  await pace()
  await open('Songs', /^one more time$/i, 'open song "One More Time"')
  await step('song: auto download', async () => {
    await session.autoDownload()
    // A song on several albums asks which one it should come from: the original studio album is first.
    const pick = page.locator('[role=dialog] .tile.pk[data-first]')
    await pick.waitFor({ timeout: 10_000 })
    const album = (await pick.locator('.nm').textContent())?.trim()
    await pick.click()
    return { album }
  })
  await step('song: finished', () => finished(/one more time/i, 10 * 60_000))
  await step('song: file checked', () => checkFiles(1, { title: /one more time/i, artist: /daft punk/i, album: /discovery/i }))

  await pace()
  await search('joy division unknown pleasures', { Albums: /^unknown pleasures$/i })
  await pace()
  await open('Albums', /^unknown pleasures$/i, 'open album "Unknown Pleasures"')
  await step('album: auto download', () => session.autoDownload())
  await step('album: finished', () => finished(/unknown pleasures/i, 20 * 60_000))
  await step('album: files checked', () => checkFiles(10, { album: /unknown pleasures/i, artist: /joy division/i }))
}

/** `spec` = "search words|album title|song count", e.g. "rihanna anti|anti|16" (the album 0.1.7 failed on: one age-restricted track). */
async function oneAlbum(spec) {
  const [words, title, count] = spec.split('|')
  if (!words || !title || !Number(count)) throw new Error(`--album wants "search words|album title|song count", got ${JSON.stringify(spec)}`)
  const literal = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const name = new RegExp(`^${literal}$`, 'i')
  // The Downloads row reads "Artist — Album"; the files' album tag may carry an edition after the title.
  const within = new RegExp(literal, 'i')
  await search(words, { Albums: name })
  await pace()
  await open('Albums', name, `open album "${title}"`)
  await step('album: auto download', () => session.autoDownload())
  await step('album: finished', () => finished(within, 45 * 60_000))
  await step('album: files checked', () => checkFiles(Number(count), { album: within }))
}

try {
  if (opts.only !== 'downloads' && opts.only !== 'album') await tours()
  if (!opts.only) await traps()
  if (opts.download || opts.only === 'downloads') await downloads()
  if (opts.only === 'album') await oneAlbum(opts.album ?? '')
} catch {
  // Recorded in the report by step().
} finally {
  const report = await session.finish()
  process.exitCode = report.ok ? 0 : 1
}
