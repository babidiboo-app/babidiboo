// Albums with the same songs: Auto on an album no whole copy exists of (by default The Seekers' "Live On",
// 22 songs, only a few on YouTube Music and no torrent) must end in "no good match", and the album page
// must then list other albums of theirs holding most of those songs that the app confirmed it can get.
// Nothing is downloaded: the suggestions are only checked, never pressed.
// --album "search words|album title|artist"
// --album-id <MusicBrainz release group id>: open that album directly instead of searching (search lists
// studio albums only, so a live album is reached this way).
// --no-auto: skip Auto and the page (for an album a whole copy may exist of, so nothing gets downloaded);
// only ask main for the albums with the same songs.
// Run: BABI_E2E_VPN=0 scripts/e2e/run.sh scripts/e2e/scenarios/album-alternatives.mjs
import { parseArgs } from 'node:util'
import { startSession, until } from '../lib.mjs'

const { values: opts } = parseArgs({
  options: {
    'run-dir': { type: 'string' },
    method: { type: 'string', default: 'debrid' },
    album: { type: 'string', default: 'the seekers live on|Live On|The Seekers' },
    'album-id': { type: 'string' },
    'no-auto': { type: 'boolean', default: false }
  }
})
const [query, title, artist] = opts.album.split('|')
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'album-alternatives' })
const { step, pace, page } = session
const same = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase()
// MusicBrainz refuses many requests while it is busy; the app caches every answer it did get, so asking again
// in the same session goes further each time.
const MB_TRIES = 8
const MB_GAP_MS = 60_000
async function retried(what, attempt) {
  for (let n = 1; ; n++) {
    try {
      return await attempt()
    } catch (error) {
      if (n >= MB_TRIES) throw error
      console.log(`   ${what}: try ${n} of ${MB_TRIES} failed (${error.message}); asking again in ${MB_GAP_MS / 1000} s`)
      await new Promise((resolve) => setTimeout(resolve, MB_GAP_MS))
    }
  }
}

try {
  const album = await step('find the album', () =>
    retried('find the album', async () => {
      if (opts['album-id']) {
        const view = await session.call('music.album', { id: opts['album-id'] })
        return { id: view.id, title: view.title, artist: view.artist, year: view.year, tracks: view.tracks.length }
      }
      const found = await session.call('music.search', { query })
      const hit = found.albums.find((a) => same(a.title, title) && same(a.artist, artist))
      if (!hit) throw new Error(`no album "${title}" by ${artist} in: ${found.albums.map((a) => `${a.title} / ${a.artist}`).join('; ')}`)
      return { id: hit.id, title: hit.title, artist: hit.artist, year: hit.year }
    })
  )
  if (!opts['no-auto']) {
    await pace()
    await step('album page', async () => {
      await session.search('music', query)
      const name = page.locator('.nm button').filter({ hasText: new RegExp(`^\\s*${title}\\s*$`, 'i') })
      const row = page.locator('#scroll .list .row').filter({ has: name }).first()
      await until('album row', async () => (await row.count()) > 0 || null, 60_000, 1000)
      await row.locator('.nm button').first().click()
      return session.settle()
    })
    await pace()
    await step('auto finds no whole copy', async () => {
      await session.autoDownload()
      return until(
        'no good match note',
        () =>
          page.evaluate(() => {
            const note = document.querySelector('#scroll p.note[role="status"]')
            const text = note && !note.hidden ? note.textContent.trim() : ''
            if (/added/i.test(text)) throw new Error(`Auto started a download: ${text}`)
            return /no good match/i.test(text) ? text : null
          }),
        10 * 60_000,
        1000
      )
    })
  }
  // Asked while the page's own walk is still going: main answers both from the one walk.
  const found = await step('albums with these songs', () =>
    retried('albums with these songs', async () => {
      const answer = await session.call('grab.albumAlternatives', { albumId: album.id })
      if (answer.reason === 'unreachable') throw new Error('MusicBrainz out of reach')
      return answer
    })
  )
  if (!opts['no-auto']) {
    await step('the album page shows them', () =>
      until(
        'alternatives section done',
        () =>
          page.evaluate(() => {
            const section = document.querySelector('section[aria-labelledby="album-alternatives"]')
            if (!section || /looking for albums/i.test(section.textContent)) return null
            return [...section.querySelectorAll('.row')].map((row) => row.textContent.trim())
          }),
        5 * 60_000,
        1000
      )
    )
    await session.screenshot('albums with these songs')
  }
  await step('main.log', () => session.mainLog().filter((line) => line.includes('[grab] album alternatives') || line.includes('[grab] Auto')))
  await step('at least one album to get, with its songs', () => {
    const lines = found.albums.map((a) => `${a.title} (${a.year || '?'}) · ${a.kind} · ${a.source} · ${a.sharedCount}/${a.wantedCount} songs, ${a.extraCount} others: ${a.shared.join(', ')}`)
    for (const line of lines) console.log(`   ${line}`)
    if (found.reason) throw new Error(`no answer: ${found.reason}`)
    if (!found.albums.some((a) => a.shared.length >= 2 && a.albumId !== album.id)) throw new Error(`nothing offered for "${album.title}"`)
    return { album, complete: found.complete, albums: lines }
  })
} catch {
  // step() recorded it.
} finally {
  process.exitCode = (await session.finish()).ok ? 0 : 1
}
