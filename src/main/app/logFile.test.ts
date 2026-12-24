import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createLogFile, createRedactor, describeError, LOG_FILE, PREVIOUS_LOG_FILE, teeConsole } from './logFile'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'babidiboo-log-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

const read = (name: string) => readFile(join(dir, name), 'utf8')

describe('log file rotation', () => {
  it('keeps the newest lines in main.log and the ones before in main.previous.log, nothing more', async () => {
    const log = createLogFile(dir, 40)
    for (let i = 0; i < 10; i++) log.write(`line ${i} ..........\n`) // 20 bytes each: two per file
    expect((await readdir(dir)).sort()).toEqual([PREVIOUS_LOG_FILE, LOG_FILE].sort())
    expect(await read(LOG_FILE)).toBe('line 8 ..........\nline 9 ..........\n')
    expect(await read(PREVIOUS_LOG_FILE)).toBe('line 6 ..........\nline 7 ..........\n')
  })

  it('carries on from the size of a file left by the last run', async () => {
    createLogFile(dir, 40).write('from last run .....\n')
    const log = createLogFile(dir, 40)
    log.write('this run ..........\n')
    log.write('rotates ...........\n')
    expect(await read(PREVIOUS_LOG_FILE)).toBe('from last run .....\nthis run ..........\n')
    expect(await read(LOG_FILE)).toBe('rotates ...........\n')
  })

  it('makes its folder, and never throws when it cannot write', async () => {
    const nested = join(dir, 'a', 'logs')
    createLogFile(nested).write('hello\n')
    expect(await readFile(join(nested, LOG_FILE), 'utf8')).toBe('hello\n')
    // A file where the folder should be: every write fails, quietly.
    const blocked = createLogFile(join(nested, LOG_FILE))
    expect(() => blocked.write('lost\n')).not.toThrow()
  })
})

describe('log redaction', () => {
  const home = '/home/someone'

  it('writes the home folder as ~, in plain, JSON-escaped and forward-slash forms', () => {
    const r = createRedactor(home)
    expect(r.redact('saved to /home/someone/.cache/babidiboo-updater/pending')).toBe('saved to ~/.cache/babidiboo-updater/pending')
    const win = createRedactor('C:\\Users\\someone')
    expect(win.redact('at C:\\Users\\someone\\AppData and "C:\\\\Users\\\\someone\\\\x" and C:/Users/someone/y')).toBe(
      'at ~\\AppData and "~\\\\x" and ~/y'
    )
  })

  it('hides keys in URLs, Authorization headers and credential fields', () => {
    const r = createRedactor(home)
    expect(r.redact('GET https://api.themoviedb.org/3/search/movie?api_key=abc123def&query=x failed')).toBe(
      'GET https://api.themoviedb.org/3/search/movie?api_key=[hidden]&query=x failed'
    )
    expect(r.redact('https://webservice.fanart.tv/v3/music/id?api_key=0123456789')).toBe('https://webservice.fanart.tv/v3/music/id?api_key=[hidden]')
    expect(r.redact('Authorization: Bearer AbC.def-123_xyz')).toBe('Authorization: Bearer [hidden]')
    expect(r.redact('{"password":"hunter22","user":"me"} token=zzz9')).toBe('{"password":"[hidden]","user":"me"} token=[hidden]')
    expect(r.redact('https://site.example/rss?passkey=0f0f0f0f')).toBe('https://site.example/rss?passkey=[hidden]')
  })

  it('hides every secret it was told about, and each value of a JSON login', () => {
    const r = createRedactor(home)
    r.hide('debridKey0123456789')
    r.hide(JSON.stringify({ username: 'someuser', password: 'longpass99' }))
    r.hide('abc') // too short to hide everywhere
    expect(r.redact('key debridKey0123456789 failed for someuser with longpass99; abc stays')).toBe(
      'key [hidden] failed for [hidden] with [hidden]; abc stays'
    )
  })

  it('leaves ordinary lines alone', () => {
    const r = createRedactor(home)
    const line = '[tor] bootstrapped via obfs4 in 12s; [builds] feed via web-tor'
    expect(r.redact(line)).toBe(line)
  })
})

describe('teeConsole', () => {
  it('sends every console level to the file, time-stamped and redacted, and still to the console', async () => {
    const methods = ['debug', 'log', 'info', 'warn', 'error'] as const
    const originals = methods.map((m) => console[m])
    const seen: unknown[][] = []
    for (const m of methods) console[m] = (...args: unknown[]) => void seen.push(args)
    try {
      const r = createRedactor('/home/someone')
      teeConsole(createLogFile(dir), r, () => new Date('2026-01-02T03:04:05.000Z'))
      console.info('[updater] saved %s', '/home/someone/x.deb')
      console.error('[ipc] failed', new Error('GET https://x.example/?api_key=secret99'))
      expect(seen[0]).toEqual(['[updater] saved %s', '/home/someone/x.deb'])
      const text = await read(LOG_FILE)
      expect(text.startsWith('2026-01-02T03:04:05.000Z INFO [updater] saved ~/x.deb\n2026-01-02T03:04:05.000Z ERROR [ipc] failed Error: GET https://x.example/?api_key=[hidden]')).toBe(true)
      expect(text).not.toContain('secret99')
      expect(text).not.toContain('/home/someone')
    } finally {
      methods.forEach((m, i) => (console[m] = originals[i]!))
    }
  })
})

describe('describeError', () => {
  it('names the error, its code and every cause on one line', () => {
    const errno = Object.assign(new Error('connect ECONNREFUSED 1.2.3.4:443'), { code: 'ECONNREFUSED' })
    const outer = new Error('fetch failed', { cause: errno })
    expect(describeError(outer)).toBe('Error: fetch failed ← Error [ECONNREFUSED]: connect ECONNREFUSED 1.2.3.4:443')
    expect(describeError('plain')).toBe('plain')
  })
})
