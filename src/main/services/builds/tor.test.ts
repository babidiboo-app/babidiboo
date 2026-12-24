import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import type { HelperProcess } from '../torrent/process'
import { BOOTSTRAP_TIMEOUT_MS, BRIDGE_BOOTSTRAP_TIMEOUT_MS, HEAD_START_MS, allowHostArgs, createTor, kvTorWayMemory, onionProbe, type TorWay, type TorWayMemory } from './tor'

interface FakeProcess extends HelperProcess {
  say(line: string): void
  exit(reason: string): void
  closed: number
  killed: number
}

function fakeProcess(): FakeProcess {
  const lines: ((line: string) => void)[] = []
  const exits: ((reason: string) => void)[] = []
  const p: FakeProcess = {
    closed: 0,
    killed: 0,
    write: () => {},
    onLine: (listener) => void lines.push(listener),
    onExit: (listener) => void exits.push(listener),
    closeInput: () => void p.closed++,
    kill: () => void p.killed++,
    say: (line) => lines.forEach((l) => l(line)),
    exit: (reason) => exits.forEach((l) => l(reason))
  }
  return p
}

/** One way only (direct): the start and lease behaviour, without bridge fallback. */
function setup() {
  const launched: FakeProcess[] = []
  const tor = createTor({
    ways: ['direct'],
    launch: () => {
      const p = fakeProcess()
      launched.push(p)
      return p
    }
  })
  return { tor, launched }
}

/** Every way, a remembered one (kept like the kv table: save and forget change what load returns), and a log. */
function setupWays(remembered: TorWay | null = null) {
  const launched: { way: TorWay; process: FakeProcess }[] = []
  const saved: TorWay[] = []
  const logs: string[] = []
  let kept = remembered
  const memory: TorWayMemory & { kept(): TorWay | null } = {
    load: () => kept,
    save: (way) => {
      saved.push(way)
      kept = way
    },
    forget: () => {
      kept = null
    },
    kept: () => kept
  }
  const tor = createTor({
    launch: (way) => {
      const process = fakeProcess()
      launched.push({ way, process })
      return process
    },
    memory,
    log: (message) => void logs.push(message)
  })
  return { tor, launched, saved, logs, memory }
}

beforeEach(() => vi.useFakeTimers())
afterEach(() => vi.useRealTimers())

describe('createTor', () => {
  it("answers with the helper's SOCKS address once it says it is ready", async () => {
    const s = setup()
    const lease = s.tor.acquire()
    s.launched[0]!.say('not json')
    s.launched[0]!.say('{"socks":"127.0.0.1:41234"}')
    await expect(lease).resolves.toMatchObject({ socks: '127.0.0.1:41234' })
  })

  it('refuses a SOCKS address that is not on this computer', async () => {
    const s = setup()
    const lease = s.tor.acquire()
    s.launched[0]!.say('{"socks":"10.0.0.1:9050"}')
    const failed = expect(lease).rejects.toThrow(/did not start within 90 s/)
    await vi.advanceTimersByTimeAsync(BOOTSTRAP_TIMEOUT_MS)
    await failed
  })

  it("rejects with the helper's reason and stops it when Tor cannot start", async () => {
    const s = setup()
    const lease = s.tor.acquire()
    s.launched[0]!.say('{"error":"no directory"}')
    await expect(lease).rejects.toThrow('Tor could not start: no directory')
    expect(s.launched[0]!.killed).toBe(1)
  })

  it('gives up after the bootstrap timeout and stops the helper', async () => {
    const s = setup()
    const lease = s.tor.acquire()
    const failed = expect(lease).rejects.toThrow('Tor did not start within 90 s')
    await vi.advanceTimersByTimeAsync(BOOTSTRAP_TIMEOUT_MS)
    await failed
    expect(s.launched[0]!.killed).toBe(1)
  })

  it('rejects when the helper exits while starting, and starts afresh next time', async () => {
    const s = setup()
    const lease = s.tor.acquire()
    s.launched[0]!.exit('exit code 1')
    await expect(lease).rejects.toThrow('Tor stopped while starting (exit code 1)')
    const again = s.tor.acquire()
    s.launched[1]!.say('{"socks":"127.0.0.1:41235"}')
    await expect(again).resolves.toMatchObject({ socks: '127.0.0.1:41235' })
  })

  it('rejects when the helper cannot be launched', async () => {
    const tor = createTor({
      ways: ['direct'],
      launch: () => {
        throw new Error('helper missing')
      }
    })
    await expect(tor.acquire()).rejects.toThrow('helper missing')
  })

  it('shares one start between users and stops the helper when the last one is done', async () => {
    const s = setup()
    const first = s.tor.acquire()
    const second = s.tor.acquire()
    s.launched[0]!.say('{"socks":"127.0.0.1:41234"}')
    const [a, b] = await Promise.all([first, second])
    expect(s.launched).toHaveLength(1)

    a.release()
    a.release()
    expect(s.launched[0]!.closed).toBe(0)
    b.release()
    expect(s.launched[0]!.closed).toBe(1)
    await vi.advanceTimersByTimeAsync(5_000)
    expect(s.launched[0]!.killed).toBe(1)

    // the next user starts a new helper
    void s.tor.acquire()
    expect(s.launched).toHaveLength(2)
  })

  it('starts a new helper when the running one died', async () => {
    const s = setup()
    const first = s.tor.acquire()
    s.launched[0]!.say('{"socks":"127.0.0.1:41234"}')
    const lease = await first
    s.launched[0]!.exit('killed')
    const next = s.tor.acquire()
    expect(s.launched).toHaveLength(2)
    lease.release()
    expect(s.launched[0]!.closed).toBe(0)
    s.launched[1]!.say('{"socks":"127.0.0.1:41235"}')
    await expect(next).resolves.toMatchObject({ socks: '127.0.0.1:41235' })
  })

  describe('on a network that blocks Tor', () => {
    it('starts obfs4 beside a direct start that is slow, takes the first ready, stops the other and remembers it', async () => {
      const s = setupWays()
      const lease = s.tor.acquire()
      expect(s.launched.map((l) => l.way)).toEqual(['direct'])
      await vi.advanceTimersByTimeAsync(HEAD_START_MS - 1)
      expect(s.launched.map((l) => l.way)).toEqual(['direct'])
      await vi.advanceTimersByTimeAsync(1)
      expect(s.launched.map((l) => l.way)).toEqual(['direct', 'obfs4'])
      s.launched[1]!.process.say('{"socks":"127.0.0.1:41236"}')
      await expect(lease).resolves.toMatchObject({ socks: '127.0.0.1:41236' })
      expect(s.launched[0]!.process.killed).toBe(1)
      expect(s.launched[1]!.process.killed).toBe(0)
      expect(s.saved).toEqual(['obfs4'])
      expect(s.logs).toEqual(['started through the built-in obfs4 bridges'])
      // snowflake was never needed
      await vi.advanceTimersByTimeAsync(BRIDGE_BOOTSTRAP_TIMEOUT_MS)
      expect(s.launched.map((l) => l.way)).toEqual(['direct', 'obfs4'])
    })

    it('keeps a direct start that wins the race even after obfs4 was started beside it', async () => {
      const s = setupWays()
      const lease = s.tor.acquire()
      await vi.advanceTimersByTimeAsync(HEAD_START_MS)
      s.launched[0]!.process.say('{"socks":"127.0.0.1:41244"}')
      await expect(lease).resolves.toMatchObject({ socks: '127.0.0.1:41244' })
      expect(s.launched[1]!.process.killed).toBe(1)
      expect(s.saved).toEqual(['direct'])
    })

    it('starts the next way at once when one fails, and fails only when every way has', async () => {
      const s = setupWays()
      const lease = s.tor.acquire()
      const failed = expect(lease).rejects.toThrow(/direct: Tor could not start: no directory; .*obfs4: Tor did not start within 180 s/)
      s.launched[0]!.process.say('{"error":"no directory"}')
      await vi.advanceTimersByTimeAsync(0)
      expect(s.launched.map((l) => l.way)).toEqual(['direct', 'obfs4'])
      await vi.advanceTimersByTimeAsync(HEAD_START_MS)
      expect(s.launched.map((l) => l.way)).toEqual(['direct', 'obfs4', 'snowflake'])
      await vi.advanceTimersByTimeAsync(BRIDGE_BOOTSTRAP_TIMEOUT_MS)
      await failed
    })

    it('a remembered direct way that reaches no onion costs the head start, not the whole probe', async () => {
      // A user's network 2026-11-16: direct starts but its onion probe times out after 2 min, obfs4 is ready in 13 s.
      let kept: TorWay | null = 'direct'
      const launched: TorWay[] = []
      const probes = new Map<string, PromiseWithResolvers<void>>()
      const tor = createTor({
        launch: (way) => {
          launched.push(way)
          const p = fakeProcess()
          queueMicrotask(() => p.say(`{"socks":"127.0.0.1:${way === 'direct' ? 41245 : 41246}"}`))
          return p
        },
        probe: (socks) => {
          const probe = Promise.withResolvers<void>()
          probes.set(socks, probe)
          return probe.promise
        },
        memory: { load: () => kept, save: (way) => void (kept = way), forget: () => void (kept = null) },
        log: () => {}
      })
      const lease = tor.acquire()
      await vi.advanceTimersByTimeAsync(HEAD_START_MS)
      expect(launched).toEqual(['direct', 'obfs4'])
      probes.get('127.0.0.1:41246')!.resolve()
      await expect(lease).resolves.toMatchObject({ socks: '127.0.0.1:41246' })
      expect(kept).toBe('obfs4')
    })

    it('tries the remembered way first, then the others in order', async () => {
      const s = setupWays('snowflake')
      const lease = s.tor.acquire()
      s.launched[0]!.process.exit('exit code 1')
      await vi.advanceTimersByTimeAsync(0)
      s.launched[1]!.process.say('{"socks":"127.0.0.1:41238"}')
      await expect(lease).resolves.toMatchObject({ socks: '127.0.0.1:41238' })
      expect(s.launched.map((l) => l.way)).toEqual(['snowflake', 'direct'])
      expect(s.saved).toEqual(['direct'])
    })

    it('does not save the way again when the remembered one works', async () => {
      const s = setupWays('obfs4')
      const lease = s.tor.acquire()
      s.launched[0]!.process.say('{"socks":"127.0.0.1:41239"}')
      await expect(lease).resolves.toBeDefined()
      expect(s.saved).toEqual([])
      expect(s.logs).toEqual(['started through the built-in obfs4 bridges'])
      expect(s.memory.kept()).toBe('obfs4')
    })

    it('forgets a remembered way that no longer starts, so the next start tries the plain order', async () => {
      const s = setupWays('obfs4')
      const first = expect(s.tor.acquire()).rejects.toThrow('obfs4: Tor did not start within 180 s')
      // A new network: obfs4 times out, and so does everything else.
      await vi.advanceTimersByTimeAsync(BRIDGE_BOOTSTRAP_TIMEOUT_MS)
      expect(s.memory.kept()).toBeNull()
      await vi.advanceTimersByTimeAsync(BOOTSTRAP_TIMEOUT_MS)
      await vi.advanceTimersByTimeAsync(BRIDGE_BOOTSTRAP_TIMEOUT_MS)
      await first
      expect(s.launched.map((l) => l.way)).toEqual(['obfs4', 'direct', 'snowflake'])
      expect(s.logs).toContain('forgot the remembered way obfs4')

      const second = s.tor.acquire()
      expect(s.launched.map((l) => l.way).slice(3)).toEqual(['direct'])
      s.launched[3]!.process.say('{"socks":"127.0.0.1:41240"}')
      await expect(second).resolves.toMatchObject({ socks: '127.0.0.1:41240' })
    })

    it('replaces a remembered way that fails with the one that then works', async () => {
      const s = setupWays('snowflake')
      const lease = s.tor.acquire()
      s.launched[0]!.process.exit('exit code 1')
      await vi.advanceTimersByTimeAsync(0)
      s.launched[1]!.process.say('{"socks":"127.0.0.1:41241"}')
      await lease
      expect(s.memory.kept()).toBe('direct')
    })

    it('forgets a remembered way that starts but reaches no onion address', async () => {
      let kept: TorWay | null = 'obfs4'
      const launched: TorWay[] = []
      const tor = createTor({
        ways: ['obfs4', 'direct'],
        launch: (way) => {
          launched.push(way)
          const p = fakeProcess()
          queueMicrotask(() => p.say(`{"socks":"127.0.0.1:${way === 'obfs4' ? 41242 : 41243}"}`))
          return p
        },
        probe: async (socks) => {
          if (socks.endsWith('41242')) throw new Error('no onion')
        },
        memory: { load: () => kept, save: (way) => void (kept = way), forget: () => void (kept = null) },
        log: () => {}
      })
      await expect(tor.acquire()).resolves.toMatchObject({ socks: '127.0.0.1:41243' })
      expect(launched).toEqual(['obfs4', 'direct'])
      expect(kept).toBe('direct')
    })

    it('rejects with every way\'s reason when none starts', async () => {
      const launched: TorWay[] = []
      const tor = createTor({
        launch: (way) => {
          launched.push(way)
          throw new Error(way === 'direct' ? 'helper missing' : 'transport missing')
        },
        log: () => {}
      })
      await expect(tor.acquire()).rejects.toThrow('direct: helper missing; obfs4: transport missing; snowflake: transport missing')
      expect(launched).toEqual(['direct', 'obfs4', 'snowflake'])
    })

    it('moves on when Tor starts but cannot reach an onion address (some directory copy was reachable, no relay)', async () => {
      const probed: string[] = []
      const launched: { way: TorWay; process: FakeProcess }[] = []
      const tor = createTor({
        launch: (way) => {
          const process = fakeProcess()
          launched.push({ way, process })
          return process
        },
        probe: async (socks) => {
          probed.push(socks)
          if (socks.endsWith(':1')) throw new Error('timed out')
        },
        log: () => {}
      })
      const lease = tor.acquire()
      launched[0]!.process.say('{"socks":"127.0.0.1:1"}')
      await vi.advanceTimersByTimeAsync(0)
      expect(launched[0]!.process.killed).toBe(1)
      launched[1]!.process.say('{"socks":"127.0.0.1:2"}')
      await expect(lease).resolves.toMatchObject({ socks: '127.0.0.1:2' })
      expect(probed).toEqual(['127.0.0.1:1', '127.0.0.1:2'])
      expect(launched.map((l) => l.way)).toEqual(['direct', 'obfs4'])
    })
  })
})

describe('kvTorWayMemory', () => {
  it('keeps, replaces and forgets the way in the kv table', () => {
    const memory = kvTorWayMemory(createTestDb())
    expect(memory.load()).toBeNull()
    memory.save('obfs4')
    expect(memory.load()).toBe('obfs4')
    memory.save('direct')
    expect(memory.load()).toBe('direct')
    memory.forget()
    expect(memory.load()).toBeNull()
  })
})

describe('onionProbe', () => {
  it('passes on the first onion Tor reaches, trying them in order', async () => {
    const tried: string[] = []
    const probe = onionProbe(
      () => ['http://aaaaaaaaaaaa.onion', 'http://bbbbbbbbbbbb.onion'],
      async (_socks, url) => {
        tried.push(url)
        if (url.includes('aaaa')) throw new Error('timed out')
      }
    )
    await probe('127.0.0.1:9')
    expect(tried).toEqual(['http://aaaaaaaaaaaa.onion', 'http://bbbbbbbbbbbb.onion'])
  })

  it('tries again until its time is up, then fails with the last reason', async () => {
    let calls = 0
    const probe = onionProbe(
      () => ['http://aaaaaaaaaaaa.onion'],
      async () => {
        calls++
        throw new Error(calls === 1 ? 'not ready' : 'timed out')
      },
      10_000
    )
    const failed = expect(probe('127.0.0.1:9')).rejects.toThrow('aaaaaaaa…: timed out')
    // tries at 0, 3, 6 and 9 s; at 12 s the time is up
    await vi.advanceTimersByTimeAsync(12_000)
    await failed
    expect(calls).toBe(4)
  })

  it('passes when a later round gets through', async () => {
    let calls = 0
    const probe = onionProbe(
      () => ['http://aaaaaaaaaaaa.onion'],
      async () => {
        if (++calls < 3) throw new Error('not ready')
      }
    )
    const passed = probe('127.0.0.1:9')
    await vi.advanceTimersByTimeAsync(6_000)
    await expect(passed).resolves.toBeUndefined()
  })

  it('passes at once when there is no onion to try', async () => {
    await expect(onionProbe(() => [])('127.0.0.1:9')).resolves.toBeUndefined()
  })
})

describe('allowHostArgs', () => {
  it("lets Tor reach each web address's host and the redirect hosts, lower case, each once", () => {
    const webs = ['https://GitHub.com/babidiboo-app/babidiboo/releases/latest/download', 'https://builds.example.org', 'https://github.com/other']
    expect(allowHostArgs(webs, ['objects.githubusercontent.com', 'github.com'])).toEqual([
      '--allow-host', 'github.com',
      '--allow-host', 'builds.example.org',
      '--allow-host', 'objects.githubusercontent.com'
    ])
  })
})
