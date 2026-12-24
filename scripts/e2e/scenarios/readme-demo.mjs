// Records the short demo of the public README: the film "Dune: Part Two" is searched,
// opened, and downloaded with Auto. Writes frames/NNNN.png and frames/list.txt (each frame and how long it
// shows, for ffmpeg's concat reader) in the run folder. A pointer is drawn over the window, as a screen
// recorder would show it. Waits are cut: a frame is only kept where something changes.
// Run: scripts/e2e/run.sh scripts/e2e/scenarios/readme-demo.mjs
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { startSession, sleep, until } from '../lib.mjs'

const { values: opts } = parseArgs({ options: { 'run-dir': { type: 'string' }, method: { type: 'string', default: 'debrid' } } })
const session = await startSession({ runDir: opts['run-dir'], method: opts.method, name: 'readme-demo' })
const dir = join(opts['run-dir'], 'frames')
mkdirSync(dir, { recursive: true })
const list = ['ffconcat version 1.0']
let count = 0
let at = { x: 760, y: 520 }

async function pointer() {
  await session.page.evaluate(({ x, y }) => {
    let el = document.getElementById('demo-pointer')
    if (!el) {
      el = document.createElement('div')
      el.id = 'demo-pointer'
      el.style.cssText = 'position:fixed;z-index:2147483647;pointer-events:none;width:24px;height:30px'
      el.innerHTML = '<svg width="24" height="30" viewBox="0 0 12 15" shape-rendering="crispEdges"><path d="M1 0h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1h1v1H7v1h1v2h1v1H7v-1H6v-2H5v1H4v1H3v1H1z" fill="#1c1f21"/><path d="M2 2h1v1h1v1h1v1h1v1h1v1h1v1h1v1H6v1H5v1H4v1H3v1H2z" fill="#e6e9ea"/></svg>'
    }
    // Last in the top layer's parent, so an open window does not cover it.
    ;(document.querySelector('dialog[open]') ?? document.body).append(el)
    el.style.left = `${x}px`
    el.style.top = `${y}px`
  }, at)
}

async function frame(seconds) {
  await pointer()
  const file = `${String(++count).padStart(4, '0')}.png`
  await session.page.screenshot({ path: join(dir, file) })
  list.push(`file ${file}`, `duration ${seconds}`)
}

/** Glides the pointer to the middle of `target`, then clicks. */
async function clickOn(target) {
  const box = await target.boundingBox()
  const to = { x: box.x + Math.min(box.width / 2, 90), y: box.y + box.height / 2 }
  const from = at
  for (let i = 1; i <= 10; i++) {
    const t = i / 10
    const ease = t * t * (3 - 2 * t)
    at = { x: from.x + (to.x - from.x) * ease, y: from.y + (to.y - from.y) * ease }
    await session.page.mouse.move(at.x, at.y)
    await frame(0.04)
  }
  await frame(0.35)
  await target.click()
}

const pictures = () =>
  session.page.waitForFunction(() => [...document.querySelectorAll('#scroll img')].every((img) => img.complete), null, { timeout: 30_000 }).catch(() => {})

try {
  const { page } = session
  // The answers a person gives once and asks babidiboo to remember: the film then starts with one click.
  await session.call('settings.update', { patch: { languages: { askBeforeAuto: false, extraLanguages: 'never' }, quality: { unsure: 'best' } } })
  await session.step('search', async () => {
    await session.tab('movies')
    await sleep(3000)
    await pictures()
    await frame(0.8)
    const box = page.locator('#q-movies')
    await clickOn(box)
    for (const letter of 'Dune') {
      await box.pressSequentially(letter)
      await frame(0.07)
    }
    await frame(0.3)
    await box.press('Enter')
    await session.settle({ ready: '#scroll article.card' })
    await pictures()
    await frame(1)
  })
  await session.step('open the film', async () => {
    await clickOn(page.locator('#scroll article.card button.tl').filter({ hasText: /dune: part two/i }).first())
    await session.settle()
    await pictures()
    await frame(1.8)
  })
  await session.step('Auto', async () => {
    await clickOn(page.locator('#scroll .hero .btns .btn.pri').first())
    let shown = ''
    await until(
      'the download to be added',
      async () => {
        const now = await page.locator('#scroll .hero').innerText()
        if (now !== shown) {
          shown = now
          await frame(0.7)
        }
        return (await session.call('downloads.list')).length > 0
      },
      180_000,
      300
    )
  })
  await session.step('download', async () => {
    await clickOn(page.locator('#menu button.mi').nth(3))
    let last = ''
    await until(
      'the film to be done',
      async () => {
        const row = (await session.call('downloads.list'))[0]
        if (row.state === 'failed') throw new Error(row.failure)
        const now = `${row.state} ${row.stage} ${Math.round(row.progress * 40)}`
        if (now !== last) {
          last = now
          await frame(row.stage === 'downloading' ? 0.12 : 0.5)
        }
        return row.state === 'done'
      },
      10 * 60_000,
      150
    )
    await sleep(500)
    await frame(3)
  })
} catch {
  // Recorded in the report by step().
} finally {
  list.push(`file ${String(count).padStart(4, '0')}.png`)
  writeFileSync(join(dir, 'list.txt'), `${list.join('\n')}\n`)
  for (const row of await session.call('downloads.list').catch(() => [])) await session.call('downloads.cancel', { id: row.id }).catch(() => {})
  const report = await session.finish()
  process.exitCode = report.ok ? 0 : 1
}
