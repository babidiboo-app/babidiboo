import { afterEach, describe, expect, it, vi } from 'vitest'
import { createPoliteClient } from '../../http/polite'
import { openDatabase } from '../../db/database'
import { createHttpCache } from './cache'
import { createPacer } from './pacer'
import { fakeClock, router } from '@test/helpers/music'

// BABIDIBOO_MUSIC_TRACE is read once, when the module loads: each test loads client.ts afresh.
async function traced(routes: Parameters<typeof router>[0]) {
  vi.stubEnv('BABIDIBOO_MUSIC_TRACE', '1')
  vi.resetModules()
  const { createMusicHttp, withInit } = await import('./client')
  const clock = fakeClock()
  const { transport } = router(routes, clock)
  const http = createMusicHttp({
    http: createPoliteClient({ transport, now: clock.now, sleep: clock.sleep }),
    cache: createHttpCache(() => openDatabase(':memory:'), clock.now),
    pacer: createPacer({ now: clock.now, sleep: clock.sleep }),
    now: clock.now,
    onBusy: () => {}
  })
  const lines: string[] = []
  vi.spyOn(console, 'log').mockImplementation((line: string) => void lines.push(line))
  return { http: withInit(http, { priority: 1, traceTag: 'page 3' }), lines }
}

afterEach(() => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
})

describe('music trace (BABIDIBOO_MUSIC_TRACE=1)', () => {
  it('names the page that asked, in one line per outside request', async () => {
    const { http, lines } = await traced([{ match: 'musicbrainz.org', body: { n: 1 } }])
    await http.json('https://musicbrainz.org/ws/2/recording?query=x')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toMatch(/^\[music\] trace GET musicbrainz\.org\/ws\/2\/recording\?query=x 200 queued \d+ ms, took \d+ ms, priority 1, for page 3$/)
  })

  it('says when an answer was busy and how long the ask paused', async () => {
    const { http, lines } = await traced([{ match: 'musicbrainz.org', replies: [{ status: 503, headers: { 'retry-after': '0' } }, { body: { n: 1 } }] }])
    await http.json('https://musicbrainz.org/ws/2/recording?query=x')
    expect(lines).toHaveLength(2)
    expect(lines[0]).toMatch(/ 503 .*, for page 3, busy - zone, pause \d+ ms$/)
    expect(lines[1]).toMatch(/ 200 .*, for page 3$/)
  })
})
