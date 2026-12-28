import { describe, expect, it } from 'vitest'
import type { PageArea } from '@shared/types'
import { createEventBus } from '../../app/events'
import { CheckNeededError, createCloudflareSolver, type BrowserCookie, type BrowserDriver, type BrowserWindowHandle } from '.'

/** A real check page: Cloudflare names the kind of check in its script; "managed" may show a box to tick. */
const CHALLENGE = "<html><title>Just a moment...</title><script>window._cf_chl_opt = { cType: 'managed' }</script></html>"
const PAGE = '<html><title>Results</title></html>'

interface Script {
  passAfterPolls?: number
  html?: string
  closeAfterPolls?: number
  neverPasses?: boolean
  /** After show(), html() has no finished page for this many polls. */
  loadingAfterShow?: number
  /** A cookie of an earlier pass is there from the start. */
  oldCookie?: boolean
}

/**
 * Windows that behave per script: after `passAfterPolls` html() reads the check page is gone.
 * `scripts` may be a function of the loaded url, so each host can behave differently.
 */
function fakeDriver(scripts: Script | ((url: string) => Script)) {
  const log = { opened: 0, shown: 0, closed: 0, loads: [] as string[], onScreen: new Set<number>(), mostOnScreen: 0, placed: [] as [number, PageArea][] }
  const driver: BrowserDriver = {
    open() {
      const id = log.opened++
      let polls = 0
      let loading = 0
      let dismissed = false
      let options: Script = typeof scripts === 'function' ? {} : scripts
      const passed = () => !options.neverPasses && polls > (options.passAfterPolls ?? 0)
      const cookies: BrowserCookie[] = [{ name: 'cf_clearance', value: 'tok', expires: 4_000_000_000 }]
      const win: BrowserWindowHandle = {
        async load(url) {
          log.loads.push(url)
          if (typeof scripts === 'function') options = scripts(url)
        },
        async html() {
          polls++
          if (loading > 0) {
            loading--
            return null
          }
          return passed() ? PAGE : (options.html ?? CHALLENGE)
        },
        async cookies() {
          return passed() || options.oldCookie ? cookies : []
        },
        userAgent: () => 'Mozilla/5.0 Test',
        show() {
          log.shown++
          loading = options.loadingAfterShow ?? 0
          log.onScreen.add(id)
          log.mostOnScreen = Math.max(log.mostOnScreen, log.onScreen.size)
        },
        place: (area) => void log.placed.push([id, area]),
        dismiss: () => void (dismissed = true),
        closedByUser: () => dismissed || (options.closeAfterPolls !== undefined && polls >= options.closeAfterPolls),
        close() {
          log.closed++
          log.onScreen.delete(id)
        }
      }
      return win
    }
  }
  return { driver, log }
}

/** Lets a solver that carries on in the background (a window waiting for a person) run to its end. */
const settle = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

function setup(driverOptions: Parameters<typeof fakeDriver>[0], solverOptions: { autoSolveMs?: number; humanMs?: number; declinedMs?: number } = {}) {
  const events = createEventBus()
  const seen: { site: string; state: string }[] = []
  events.subscribe((event, payload) => {
    if (event === 'cloudflare.check') seen.push(payload as { site: string; state: string })
  })
  const { driver, log } = fakeDriver(driverOptions)
  const lines: string[] = []
  let clock = 1_000_000
  const solver = createCloudflareSolver(
    { events },
    { driver, sleep: async (ms) => void (clock += ms), now: () => clock, pollMs: 500, log: (line) => void lines.push(line), ...solverOptions }
  )
  return { solver, log, seen, lines, advance: (ms: number) => void (clock += ms) }
}

describe('cloudflare solver', () => {
  it('passes in the hidden window without ever showing it', async () => {
    const { solver, log, seen } = setup({ passAfterPolls: 3 })
    const got = await solver.clearance('https://site.test/search', 'Site')
    expect(got.cookies).toBe('cf_clearance=tok')
    expect(got.userAgent).toBe('Mozilla/5.0 Test')
    expect(log.shown).toBe(0)
    expect(log.closed).toBe(1)
    expect(seen).toEqual([])
  })

  it('shows the window when the check does not pass by itself; the asker is told at once, the window carries on and the pass is remembered', async () => {
    const { solver, log, seen } = setup({ passAfterPolls: 60 }, { autoSolveMs: 5_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'shown', code: 'FORBIDDEN' })
    expect(log.shown).toBe(1)
    await settle()
    expect(seen.map((s) => s.state)).toEqual(['shown', 'passed'])
    expect(seen[0]!.site).toBe('Site')
    expect(log.onScreen.size).toBe(0)
    // the next search finds the clearance ready
    expect((await solver.clearance('https://site.test/search', 'Site')).cookies).toBe('cf_clearance=tok')
    expect(log.opened).toBe(1)
  })

  it('shows it at once for a check that needs a person', async () => {
    const { solver, log } = setup({ passAfterPolls: 4, html: "<title>Just a moment...</title><script>cType: 'interactive'</script>" })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    expect(log.shown).toBe(1)
    await settle()
    expect((await solver.clearance('https://site.test/', 'Site')).cookies).toBe('cf_clearance=tok')
  })

  it('remembers the clearance per host until it expires', async () => {
    const { solver, log } = setup({})
    await solver.clearance('https://site.test/a', 'Site')
    await solver.clearance('https://site.test/b', 'Site')
    expect(log.opened).toBe(1)
    await solver.clearance('https://other.test/', 'Other')
    expect(log.opened).toBe(2)
  })

  it('drops a clearance the site took before and then refused: the next request opens the window again', async () => {
    const { solver, log } = setup({})
    await solver.clearance('https://site.test/a', 'Site')
    solver.refused('https://site.test/a', 'Site', true)
    await solver.clearance('https://site.test/b', 'Site')
    expect(log.opened).toBe(2)
  })

  it('does not ask again for a while when the site refuses a clearance it never took: no loop back to the box', async () => {
    const { solver, log, advance } = setup({}, { declinedMs: 60_000 })
    await solver.clearance('https://site.test/a', 'Site')
    solver.refused('https://site.test/a', 'Site', false)
    await expect(solver.clearance('https://site.test/b', 'Site')).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'declined' })
    expect(log.opened).toBe(1)
    advance(60_001)
    await solver.clearance('https://site.test/c', 'Site')
    expect(log.opened).toBe(2)
  })

  it('shares one window between simultaneous requests for the same host', async () => {
    const { solver, log } = setup({ passAfterPolls: 2 })
    const [a, b] = await Promise.all([solver.clearance('https://site.test/a', 'Site'), solver.clearance('https://site.test/b', 'Site')])
    expect(a).toBe(b)
    expect(log.opened).toBe(1)
  })

  it('reports failed and closes the window when the person does not pass in time', async () => {
    const { solver, log, seen } = setup({ neverPasses: true }, { autoSolveMs: 1_000, humanMs: 5_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(seen.map((s) => s.state)).toEqual(['shown', 'failed'])
    expect(log.closed).toBe(1)
    expect(log.onScreen.size).toBe(0)
  })

  it('reports failed when the person closes the window', async () => {
    const { solver, log, seen } = setup({ neverPasses: true, closeAfterPolls: 8 }, { autoSolveMs: 1_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(seen.at(-1)?.state).toBe('failed')
    expect(log.closed).toBe(1)
    expect(log.onScreen.size).toBe(0)
  })

  it('a window that cannot load the site fails as NETWORK', async () => {
    const driver: BrowserDriver = {
      open: () => ({
        load: () => Promise.reject(new Error('net::ERR_NAME_NOT_RESOLVED')),
        html: async () => '',
        cookies: async () => [],
        userAgent: () => 'x',
        show() {},
        place() {},
        dismiss() {},
        closedByUser: () => false,
        close() {}
      })
    }
    const solver = createCloudflareSolver({ events: createEventBus() }, { driver })
    await expect(solver.clearance('https://nowhere.test/', 'Nowhere')).rejects.toMatchObject({ code: 'NETWORK' })
  })
})

describe('cloudflare solver: the box in the app', () => {
  const INTERACTIVE = "<title>Just a moment...</title><script>cType: 'interactive'</script>"
  const AREA = { x: 10, y: 20, width: 300, height: 400 }

  it('places the check on screen, and only while it is there', async () => {
    const { solver, log } = setup((url) => (url.includes('first.test') ? { passAfterPolls: 20, html: INTERACTIVE } : { neverPasses: true, html: INTERACTIVE }))
    solver.place(AREA)
    await Promise.allSettled([solver.clearance('https://first.test/', 'First'), solver.clearance('https://second.test/', 'Second')])
    solver.place(AREA)
    await settle()
    solver.place(AREA)
    expect(log.placed).toEqual([[0, AREA]])
  })

  it('closing the box ends the check and leaves the site out for a while', async () => {
    const { solver, seen, lines } = setup({ neverPasses: true, html: INTERACTIVE })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    solver.dismiss()
    await settle()
    expect(seen.map((s) => s.state)).toEqual(['shown', 'failed'])
    expect(lines.at(-1)).toBe('Site closed site.test (not asked again for 10 min)')
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'declined' })
  })

  it('an old pass in the cookies does not count while the page is still loading for the person', async () => {
    const { solver, seen } = setup({ neverPasses: true, oldCookie: true, html: INTERACTIVE, loadingAfterShow: 3 }, { humanMs: 5_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(seen.map((s) => s.state)).toEqual(['shown', 'failed'])
  })
})

describe('cloudflare solver: the main log', () => {
  /** The fake cookie expires at 4_000_000_000 s; the solver keeps a minute in hand. */
  const GOOD_UNTIL = new Date(4_000_000_000_000 - 60_000).toISOString()

  it('logs each state change as "<site> <state> <host>", with no cookie or token in it', async () => {
    const { solver, lines } = setup({ passAfterPolls: 60 }, { autoSolveMs: 5_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    await solver.clearance('https://site.test/a', 'Site')
    await solver.clearance('https://site.test/b', 'Site')
    solver.refused('https://site.test/b', 'Site', false)
    expect(lines).toEqual([
      'Site shown site.test (did not pass by itself)',
      'Site passed site.test',
      `Site reused site.test (stored pass, good until ${GOOD_UNTIL})`,
      'Site refused site.test (the site never took this pass; not asked again for 10 min)',
      'Site dropped site.test (stored pass refused)'
    ])
    expect(lines.join('\n')).not.toMatch(/cf_clearance|tok\b|Mozilla/)
  })

  it('logs a stored pass that ran out as dropped', async () => {
    const { solver, lines, advance } = setup({})
    await solver.clearance('https://site.test/', 'Site')
    advance(4_000_000_000_000)
    await solver.clearance('https://site.test/', 'Site')
    expect(lines).toEqual(['Site passed site.test (by itself)', 'Site dropped site.test (stored pass ran out)', 'Site passed site.test (by itself)'])
  })

  it('logs a window the person closed as closed', async () => {
    const { solver, lines } = setup({ neverPasses: true, closeAfterPolls: 8 }, { autoSolveMs: 1_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(lines).toEqual(['Site shown site.test (did not pass by itself)', 'Site closed site.test (not asked again for 10 min)'])
  })

  it('logs a check not passed in time as failed', async () => {
    const { solver, lines } = setup({ neverPasses: true }, { autoSolveMs: 1_000, humanMs: 5_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(lines).toEqual(['Site shown site.test (did not pass by itself)', 'Site failed site.test (not passed in time; not asked again for 10 min)'])
  })
})

describe('cloudflare solver: a search never waits on a person', () => {
  const INTERACTIVE = "<title>Just a moment...</title><script>cType: 'interactive'</script>"
  const SPINNER = "<title>Just a moment...</title><script>cType: 'non-interactive'</script>"

  it('a spinner that clears by itself is never shown', async () => {
    const { solver, log, seen } = setup({ passAfterPolls: 6, html: SPINNER })
    await solver.clearance('https://site.test/', 'Site')
    expect(log.shown).toBe(0)
    expect(seen).toEqual([])
  })

  it('a spinner that does not clear within the automatic time is unpassable, never shown, and not asked again at once', async () => {
    const { solver, log, seen } = setup({ neverPasses: true, html: SPINNER }, { autoSolveMs: 2_000, declinedMs: 60_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'unpassable', site: 'Site' })
    expect(log.shown).toBe(0)
    expect(log.closed).toBe(1)
    expect(seen).toEqual([])
    await expect(solver.clearance('https://site.test/x', 'Site')).rejects.toMatchObject({ reason: 'declined' })
    expect(log.opened).toBe(1)
  })

  it('a check page with no box to tick (its script never started) is unpassable and never shown', async () => {
    // What a LimeTorrents mirror left on screen: the title, and only "Enable JavaScript and cookies to continue".
    const STUCK = '<html><title>Just a moment...</title><body><span id="challenge-error-text">Enable JavaScript and cookies to continue</span></body></html>'
    const { solver, log, lines } = setup({ neverPasses: true, html: STUCK }, { autoSolveMs: 2_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'unpassable' })
    expect(log.shown).toBe(0)
    expect(lines).toEqual(['Site failed site.test (cannot be passed in the built-in browser; not asked again for 10 min)'])
  })

  it('only one window is on screen: a second site that needs a person leaves its search out', async () => {
    const { solver, log, seen } = setup((url) => (url.includes('first.test') ? { passAfterPolls: 40, html: INTERACTIVE } : { neverPasses: true, html: INTERACTIVE }))
    const [first, second] = await Promise.allSettled([solver.clearance('https://first.test/', 'First'), solver.clearance('https://second.test/', 'Second')])
    expect((first as PromiseRejectedResult).reason).toMatchObject({ reason: 'shown' })
    expect((second as PromiseRejectedResult).reason).toBeInstanceOf(CheckNeededError)
    expect((second as PromiseRejectedResult).reason).toMatchObject({ reason: 'busy', code: 'FORBIDDEN' })
    await settle()
    expect(log.mostOnScreen).toBe(1)
    expect(log.shown).toBe(1)
    expect(log.onScreen.size).toBe(0)
    expect(seen.map((s) => `${s.site}:${s.state}`)).toEqual(['First:shown', 'First:passed'])
  })

  it('a busy site is not declined: it is asked again once the screen is free', async () => {
    const { solver, log } = setup((url) => (url.includes('first.test') ? { passAfterPolls: 10, html: INTERACTIVE } : { passAfterPolls: 3, html: INTERACTIVE }))
    const [, second] = await Promise.allSettled([solver.clearance('https://first.test/', 'First'), solver.clearance('https://second.test/', 'Second')])
    expect((second as PromiseRejectedResult).reason).toMatchObject({ reason: 'busy' })
    await settle()
    await expect(solver.clearance('https://second.test/', 'Second')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect((await solver.clearance('https://second.test/', 'Second')).cookies).toBe('cf_clearance=tok')
    expect(log.shown).toBe(2)
    expect(log.mostOnScreen).toBe(1)
  })

  it('whoever asks while the window is on screen is told at once, and the window is not opened twice', async () => {
    const { solver, log } = setup({ passAfterPolls: 50, html: INTERACTIVE })
    const first = solver.clearance('https://site.test/a', 'Site')
    const joined = solver.clearance('https://site.test/b', 'Site')
    await expect(first).rejects.toMatchObject({ reason: 'shown' })
    await expect(joined).rejects.toMatchObject({ reason: 'shown' })
    await expect(solver.clearance('https://site.test/c', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    expect(log.opened).toBe(1)
    await settle()
  })

  it('a window nobody answers closes after humanMs and the site is left alone until declinedMs is over', async () => {
    const { solver, log, seen, advance } = setup({ neverPasses: true, html: INTERACTIVE }, { humanMs: 5_000, declinedMs: 60_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(seen.map((s) => s.state)).toEqual(['shown', 'failed'])
    expect(log.onScreen.size).toBe(0)
    // asked again right away: refused without opening anything
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ name: 'CheckNeededError', reason: 'declined' })
    expect(log.opened).toBe(1)
    // later: offered again
    advance(60_001)
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    expect(log.opened).toBe(2)
    expect(log.shown).toBe(2)
  })

  it('a window the person closed leaves the site declined for a while', async () => {
    const { solver, log } = setup({ neverPasses: true, html: INTERACTIVE, closeAfterPolls: 4 }, { declinedMs: 60_000 })
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    await expect(solver.clearance('https://site.test/', 'Site')).rejects.toMatchObject({ reason: 'declined' })
    expect(log.opened).toBe(1)
    expect(log.onScreen.size).toBe(0)
  })

  it('a site that passed is served from the cache while another one is declined', async () => {
    const { solver, log } = setup((url) => (url.includes('bad.test') ? { neverPasses: true, html: INTERACTIVE } : {}))
    await solver.clearance('https://good.test/', 'Good')
    await expect(solver.clearance('https://bad.test/', 'Bad')).rejects.toMatchObject({ reason: 'shown' })
    await settle()
    await solver.clearance('https://good.test/again', 'Good')
    expect(log.opened).toBe(2)
  })
})
