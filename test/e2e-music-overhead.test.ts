// scripts/e2e/music-overhead.mjs splits a music step's time to first content between the services and
// the app. A refusal pauses its whole host, so a page waiting in line behind another page's refusal
// waits on the service, not on the app.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

const script = join(__dirname, '..', 'scripts', 'e2e', 'music-overhead.mjs')
const T0 = Date.parse('2026-10-27T10:00:00.000Z')
const iso = (ms: number): string => new Date(T0 + ms).toISOString()
const trace = (endMs: number, what: string): string => `${iso(endMs)} LOG [music] trace ${what}`

let dir = ''
afterEach(() => rmSync(dir, { recursive: true, force: true }))

function overhead(log: string[], step: { at: number; firstMs: number }): string {
  dir = mkdtempSync(join(tmpdir(), 'music-overhead-'))
  const report = { steps: [{ step: 'human: song', ok: true, detail: { at: T0 + step.at, firstMs: step.firstMs } }], pageErrors: [], crashes: [] }
  writeFileSync(join(dir, 'report.json'), JSON.stringify(report))
  writeFileSync(join(dir, 'main.log'), `${log.join('\n')}\n`)
  return execFileSync('node', [script, dir], { encoding: 'utf8' })
}

/** The step's row: first, api, busy, behind, pace, app (seconds), requests, refusals. */
const row = (out: string): number[] => out.split('\n').find((l) => l.startsWith('human: song'))!.slice(52).trim().split(/\s+/).map(Number)

describe('music-overhead.mjs', () => {
  it('counts the wait behind a picture\'s busy pause as busy, the rest of the line as pace, not as the app', () => {
    const out = overhead(
      [
        // A picture refused with MusicBrainz's global window 0.5 s before the click: the host pauses 3 s.
        trace(-500, 'GET musicbrainz.org/ws/2/artist/a?fmt=json&inc=url-rels 503 queued 0 ms, took 30 ms, priority -1, for picture, busy global zone, pause 3000 ms'),
        trace(0, 'page 2 opened'),
        // The song's request waited in line from the click until 3.0 s, then took 0.1 s.
        trace(3100, 'GET musicbrainz.org/ws/2/recording/r?fmt=json 200 queued 3000 ms, took 100 ms, priority 1, for page 2')
      ],
      { at: 0, firstMs: 3200 }
    )
    const [first, api, busy, behind, pace, app] = row(out)
    expect([first, api, busy, behind, pace, app]).toEqual([3.2, 0.1, 2.5, 0, 0.5, 0.1])
  })

  it('reads an address holding spaces whole: two searches are not one asked twice', () => {
    const out = overhead(
      [
        trace(0, 'page 1 opened'),
        trace(200, 'GET musicbrainz.org/ws/2/artist?fmt=json&query=radiohead karma police 200 queued 0 ms, took 100 ms, priority 1, for page 1'),
        trace(1300, 'GET musicbrainz.org/ws/2/artist?fmt=json&query=radiohead ok computer 200 queued 900 ms, took 100 ms, priority 1, for page 1')
      ],
      { at: 0, firstMs: 1400 }
    )
    expect(out).toContain('asked again after a 200 (should be none): 0')
    expect(row(out)[6]).toBe(2)
  })
})
