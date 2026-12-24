import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { HelperClient, isAbortError } from './helper'
import { helperFileName, locateHelper, locateTransport, transportFileName } from './locate'
import type { HelperProcess } from './process'
import { HelperError, PROTOCOL_VERSION, type HelperEvent } from './protocol'

/** A helper whose answers the test writes by hand. */
function scripted() {
  const lines: ((line: string) => void)[] = []
  const exits: ((reason: string) => void)[] = []
  const written: Record<string, unknown>[] = []
  let alive = true
  const process: HelperProcess = {
    write: (line) => {
      if (!alive) throw new Error('closed')
      written.push(JSON.parse(line) as Record<string, unknown>)
    },
    onLine: (l) => lines.push(l),
    onExit: (l) => exits.push(l),
    closeInput: () => {},
    kill: () => die('killed')
  }
  const say = (message: unknown) => lines.forEach((l) => l(typeof message === 'string' ? message : JSON.stringify(message)))
  const die = (reason: string) => {
    alive = false
    exits.forEach((l) => l(reason))
  }
  return { process, written, say, die }
}

function setup() {
  const helper = scripted()
  const events: HelperEvent[] = []
  const onCrash = vi.fn()
  const client = new HelperClient({ launch: () => helper.process, args: [], onEvent: (e) => events.push(e), onCrash })
  const start = async () => {
    const started = client.start()
    helper.say({ id: 1, ok: true, result: { protocol: PROTOCOL_VERSION, version: 'x', listenPort: null } })
    await started
  }
  return { helper, events, onCrash, client, start }
}

describe('helper client', () => {
  it('matches answers to requests by id even when they arrive out of order', async () => {
    const { helper, client, start } = setup()
    await start()
    const first = client.call('status', { infohash: 'a' })
    const second = client.call('status', { infohash: 'b' })
    const [one, two] = helper.written.slice(1).map((w) => w.id)
    helper.say({ id: two, ok: true, result: 'for b' })
    helper.say({ id: one, ok: true, result: 'for a' })
    await expect(first).resolves.toBe('for a')
    await expect(second).resolves.toBe('for b')
  })

  it('turns a refusal into a HelperError carrying the helper’s code', async () => {
    const { helper, client, start } = setup()
    await start()
    const call = client.call('add')
    helper.say({ id: helper.written[1]!.id, ok: false, error: { code: 'disk_full', message: 'no space' } })
    await expect(call).rejects.toMatchObject({ name: 'HelperError', code: 'disk_full', message: 'no space' })
  })

  it('passes events on and ignores lines that are not protocol messages', async () => {
    const { helper, events, client, start } = setup()
    await start()
    helper.say('this is not json')
    helper.say('42')
    helper.say({ id: 999, ok: true, result: 1 })
    helper.say({ event: 'completed', infohash: 'ab' })
    expect(events).toEqual([{ event: 'completed', infohash: 'ab' }])
    expect(client.running).toBe(true)
  })

  it('refuses a helper that speaks another protocol version', async () => {
    const { helper, client } = setup()
    const started = client.start()
    helper.say({ id: 1, ok: true, result: { protocol: PROTOCOL_VERSION + 1, version: 'x', listenPort: null } })
    await expect(started).rejects.toMatchObject({ code: 'protocol' })
    expect(client.running).toBe(false)
  })

  it('answers what the helper asks even before it said hello', async () => {
    const helper = scripted()
    let launchedWith: string[] | null = null
    const client = new HelperClient({
      launch: (a) => {
        launchedWith = a
        return helper.process
      },
      args: ['--state-dir', '/s'],
      onEvent: (e) => {
        if (e.event === 'resolve') client.answer('resolved', { query: e.query, addresses: ['203.0.113.5'], error: null })
      },
      onCrash: () => {}
    })
    const started = client.start()
    expect(launchedWith).toEqual(['--state-dir', '/s'])
    helper.say({ event: 'resolve', query: 7, host: 'tracker.example' })
    expect(helper.written.at(-1)).toMatchObject({ cmd: 'resolved', query: 7, addresses: ['203.0.113.5'], error: null })
    helper.say({ id: 1, ok: true, result: { protocol: PROTOCOL_VERSION, version: 'x', listenPort: null } })
    await expect(started).resolves.toMatchObject({ protocol: PROTOCOL_VERSION })
  })

  it('aborting a call rejects at once and cancels it in the helper, ignoring the late answer', async () => {
    const { helper, client, start } = setup()
    await start()
    const controller = new AbortController()
    const call = client.call('add', {}, controller.signal)
    const id = helper.written[1]!.id
    controller.abort()
    await expect(call).rejects.toSatisfy(isAbortError)
    expect(helper.written[2]).toMatchObject({ cmd: 'cancel', target: id })
    helper.say({ id, ok: false, error: { code: 'cancelled', message: 'x' } })
  })

  it('a call with an already-aborted signal never reaches the helper', async () => {
    const { helper, client, start } = setup()
    await start()
    await expect(client.call('add', {}, AbortSignal.abort())).rejects.toSatisfy(isAbortError)
    expect(helper.written).toHaveLength(1)
  })

  it('a crash fails every waiting call and is reported once; a requested stop is not a crash', async () => {
    const crashed = setup()
    await crashed.start()
    const waiting = crashed.client.call('status')
    crashed.helper.die('killed by SIGSEGV')
    await expect(waiting).rejects.toMatchObject({ code: 'exited' })
    expect(crashed.onCrash).toHaveBeenCalledTimes(1)
    expect(crashed.client.running).toBe(false)
    await expect(crashed.client.call('status')).rejects.toBeInstanceOf(HelperError)

    const orderly = setup()
    await orderly.start()
    const stopping = orderly.client.stop(1000)
    orderly.helper.say({ id: orderly.helper.written[1]!.id, ok: true, result: {} })
    orderly.helper.die('exit code 0')
    await stopping
    expect(orderly.onCrash).not.toHaveBeenCalled()
  })

  it('kills a helper that does not leave within the grace time', async () => {
    vi.useFakeTimers()
    try {
      const { client, start, helper } = setup()
      await start()
      const kill = vi.spyOn(helper.process, 'kill')
      const stopping = client.stop(50)
      await vi.advanceTimersByTimeAsync(60)
      await stopping
      expect(kill).toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a helper that dies before saying hello fails start() without counting as a crash', async () => {
    const { helper, client, onCrash } = setup()
    const started = client.start()
    helper.die('exit code 1')
    await expect(started).rejects.toMatchObject({ code: 'exited' })
    expect(onCrash).not.toHaveBeenCalled()
  })
})

describe('finding the helper program', () => {
  it('names the file per system and architecture', () => {
    expect(helperFileName('linux', 'x64')).toBe('babidiboo-torrent-linux-x64')
    expect(helperFileName('darwin', 'arm64')).toBe('babidiboo-torrent-darwin-arm64')
    expect(helperFileName('win32', 'x64')).toBe('babidiboo-torrent-win32-x64.exe')
  })

  it('returns the path when the file is there and a clear error when it is not', () => {
    expect(locateHelper('/app/bin', 'linux', 'x64', () => true)).toBe(join('/app/bin', 'babidiboo-torrent-linux-x64'))
    expect(() => locateHelper('/app/bin', 'linux', 'x64', () => false)).toThrowError(/pnpm build:helper/)
    try {
      locateHelper('/app/bin', 'linux', 'x64', () => false)
    } catch (error) {
      expect((error as HelperError).code).toBe('unavailable')
    }
  })

  it('finds the Tor bridge transport next to it, named the same way', () => {
    expect(transportFileName('darwin', 'arm64')).toBe('lyrebird-darwin-arm64')
    expect(transportFileName('win32', 'x64')).toBe('lyrebird-win32-x64.exe')
    expect(locateTransport('/app/bin', 'linux', 'x64', () => true)).toBe(join('/app/bin', 'lyrebird-linux-x64'))
    expect(() => locateTransport('/app/bin', 'linux', 'x64', () => false)).toThrowError(/pnpm build:transport/)
  })
})
