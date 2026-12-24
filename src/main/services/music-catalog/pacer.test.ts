import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import { fakeClock } from '@test/helpers/music'
import { createPacer, SLOW_FOR_MS } from './pacer'

function setup(spacing = 1500) {
  const clock = fakeClock(0)
  const pacer = createPacer({ now: clock.now, sleep: clock.sleep, spacingMs: () => spacing })
  const starts: number[] = []
  const job = (label = '') => async () => {
    starts.push(clock.now())
    return label
  }
  return { clock, pacer, starts, job }
}

describe('pacer', () => {
  it('starts the first request at once, then keeps the spacing between the rest', async () => {
    const { pacer, starts, job } = setup()
    await Promise.all([pacer.run('mb', job()), pacer.run('mb', job()), pacer.run('mb', job())])
    expect(starts).toEqual([0, 1500, 3000])
  })

  it('does not wait when enough time passed on its own', async () => {
    const { pacer, clock, starts, job } = setup()
    await pacer.run('mb', job())
    clock.advance(5000)
    await pacer.run('mb', job())
    expect(starts).toEqual([0, 5000])
    expect(clock.waits).toEqual([])
  })

  it('keeps hosts independent', async () => {
    const { pacer, starts, job } = setup()
    await Promise.all([pacer.run('a', job()), pacer.run('b', job())])
    expect(starts).toEqual([0, 0])
  })

  it('runs jobs of one host one at a time, in call order', async () => {
    const { pacer, clock } = setup(0)
    const order: string[] = []
    let running = 0
    let most = 0
    const job = (name: string) => async () => {
      running++
      most = Math.max(most, running)
      order.push(name)
      await new Promise((r) => setImmediate(r))
      running--
      clock.advance(1)
    }
    await Promise.all(['a', 'b', 'c'].map((n) => pacer.run('mb', job(n))))
    expect(order).toEqual(['a', 'b', 'c'])
    expect(most).toBe(1)
  })

  it('lets a higher priority go ahead of what is still waiting, but never interrupts what runs', async () => {
    const { pacer, job } = setup()
    const order: string[] = []
    const named = (name: string) => async () => (order.push(name), name)
    await Promise.all([
      pacer.run('mb', named('running')),
      pacer.run('mb', named('background 1')),
      pacer.run('mb', named('background 2')),
      pacer.run('mb', named('search 1'), 1),
      pacer.run('mb', named('search 2'), 1),
      pacer.run('other', job('x'))
    ])
    expect(order).toEqual(['running', 'search 1', 'search 2', 'background 1', 'background 2'])
  })

  it('moves a waiting job up the line when its rank is raised', async () => {
    const { pacer } = setup()
    const order: string[] = []
    const named = (name: string) => async () => void order.push(name)
    const picture = { priority: -1 }
    const all = Promise.all([pacer.run('mb', named('running')), pacer.run('mb', named('picture'), picture), pacer.run('mb', named('page'), 0)])
    picture.priority = 0.5
    await all
    expect(order).toEqual(['running', 'picture', 'page'])
  })

  it('a failed job does not block the queue and still counts towards the spacing', async () => {
    const { pacer, starts, job } = setup()
    const failing = pacer.run('mb', async () => {
      starts.push(0)
      throw new Error('boom')
    })
    const next = pacer.run('mb', job())
    await expect(failing).rejects.toThrow('boom')
    await next
    expect(starts).toEqual([0, 1500])
  })

  it('doubles the spacing for two minutes after the service says it is busy', async () => {
    const { pacer, clock, starts, job } = setup()
    await expect(pacer.run('mb', async () => { starts.push(clock.now()); throw new AppError('SERVICE_BUSY', 'busy') })).rejects.toThrow('busy')
    await pacer.run('mb', job())
    expect(starts).toEqual([0, 3000])
    clock.advance(SLOW_FOR_MS)
    await pacer.run('mb', job())
    await pacer.run('mb', job())
    expect(starts.slice(2).map((t, i, a) => (i === 0 ? 0 : t - a[i - 1]!))).toEqual([0, 1500])
  })

  it('holds everything until a rate-limit reset time', async () => {
    const { pacer, starts, job } = setup()
    await pacer.run('lb', job())
    pacer.holdUntil('lb', 20_000)
    await pacer.run('lb', job())
    expect(starts).toEqual([0, 20_000])
  })

  it('counts what is waiting', async () => {
    const { pacer, job } = setup()
    const all = Promise.all([pacer.run('mb', job()), pacer.run('mb', job())])
    expect(pacer.pending('mb')).toBe(2)
    await all
    expect(pacer.pending('mb')).toBe(0)
  })

  it('drops a job still waiting when its signal aborts, and keeps the others in line', async () => {
    const { pacer, starts, job } = setup()
    const left = new AbortController()
    const first = pacer.run('mb', job('a'))
    const dropped = pacer.run('mb', job('b'), 0, left.signal)
    const third = pacer.run('mb', job('c'))
    left.abort()
    await expect(dropped).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(await Promise.all([first, third])).toEqual(['a', 'c'])
    expect(starts).toEqual([0, 1500])
    expect(pacer.pending('mb')).toBe(0)
  })

  it('refuses a job whose signal already aborted', async () => {
    const { pacer, starts, job } = setup()
    await expect(pacer.run('mb', job(), 0, AbortSignal.abort())).rejects.toMatchObject({ code: 'CANCELLED' })
    expect(starts).toEqual([])
  })

  it('honours a hold that grows while the queue sleeps', async () => {
    const { pacer, starts, clock } = setup()
    const held = async (): Promise<void> => {
      starts.push(clock.now())
      pacer.holdUntil('mb', clock.now() + 10_000)
    }
    await Promise.all([pacer.run('mb', held), pacer.run('mb', held), pacer.run('mb', held)])
    expect(starts).toEqual([0, 10_000, 20_000])
  })
})
