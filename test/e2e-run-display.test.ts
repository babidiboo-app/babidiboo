// scripts/e2e/run.sh starts each run on its own random X display, so two runs on the computer's own line
// (one network namespace, where X also listens on an abstract socket named after the display) never
// share one X server.
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const runSh = readFileSync(join(__dirname, '..', 'scripts', 'e2e', 'run.sh'), 'utf8')

describe('e2e run.sh display', () => {
  it('passes xvfb-run a random display number', () => {
    const match = runSh.match(/^\s*dbus-run-session -- xvfb-run -a -n (\$\(\([^)]*\)\))/m)
    expect(match).toBeTruthy()
    const numbers = new Set<number>()
    for (let i = 0; i < 40; i++) {
      const n = Number(execFileSync('bash', ['-c', `echo ${match![1]}`], { encoding: 'utf8' }).trim())
      expect(n).toBeGreaterThanOrEqual(200)
      expect(n).toBeLessThan(800)
      numbers.add(n)
    }
    expect(numbers.size).toBeGreaterThan(20)
  })
})
