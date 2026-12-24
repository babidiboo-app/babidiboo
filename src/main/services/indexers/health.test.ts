import { describe, expect, it } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import {
  addressesToTry,
  applyTrials,
  type AddressStat,
  type Health,
  orderAddresses,
  workingAfter,
  BASE_COOLDOWN_MS,
  cooldownMs,
  createHealthStore,
  FAILED_ROUNDS_BEFORE_DISABLE,
  freshHealth,
  isDisabled,
  MAX_COOLDOWN_MS,
  recordFailure,
  recordSuccess
} from './health'

const T0 = Date.parse('2026-10-20T12:00:00Z')

const A = 'https://a.test/'
const B = 'https://b.test/'
const C = 'https://c.test/'
const stat = (over: Partial<AddressStat> = {}): AddressStat => ({ ms: null, challenged: false, failures: 0, triedAt: new Date(T0 - 2 * 3_600_000).toISOString(), ...over })
const known = (addresses: Record<string, AddressStat>, workingUrl: string | null = null): Health => ({ ...freshHealth(), workingUrl, addresses })
const hoursAgo = (h: number): string => new Date(T0 - h * 3_600_000).toISOString()

describe('orderAddresses', () => {
  const links = ['https://a.test/', 'https://b.test', 'https://c.test/']

  it('lists the addresses in order, with trailing slashes, when nothing is known', () => {
    expect(orderAddresses(links, freshHealth())).toEqual([A, B, C])
  })

  it('puts the address that worked last first when nothing says another is better', () => {
    expect(orderAddresses(links, { ...freshHealth(), workingUrl: C })).toEqual([C, A, B])
  })

  it('drops a remembered address the definition no longer lists (it moved to legacy), and its record', () => {
    expect(orderAddresses(links, known({ 'https://old.test/': stat({ ms: 1 }) }, 'https://old.test/'))).toEqual([A, B, C])
  })

  it('has nothing to try when the definition lists no address', () => {
    expect(orderAddresses([], { ...freshHealth(), workingUrl: A })).toEqual([])
  })

  it('prefers the fastest address', () => {
    expect(orderAddresses(links, known({ [A]: stat({ ms: 900 }), [B]: stat({ ms: 200 }), [C]: stat({ ms: 400 }) }))).toEqual([B, C, A])
  })

  it('puts an address that never answered after the ones that did', () => {
    expect(orderAddresses(links, known({ [B]: stat({ ms: 5000 }), [A]: stat({ failures: 0 }) }))).toEqual([B, A, C])
  })

  it('keeps the address that worked last while it is not markedly slower than the fastest', () => {
    const health = known({ [A]: stat({ ms: 300 }), [B]: stat({ ms: 160 }) }, A)
    expect(orderAddresses(links, health).slice(0, 2)).toEqual([A, B])
    // 2x faster but under the margin: still the same address
    expect(orderAddresses(links, known({ [A]: stat({ ms: 400 }), [B]: stat({ ms: 150 }) }, A)).slice(0, 2)).toEqual([A, B])
  })

  it('moves on from the address that worked last once it is markedly slower than another', () => {
    expect(orderAddresses(links, known({ [A]: stat({ ms: 1500 }), [B]: stat({ ms: 300 }) }, A)).slice(0, 2)).toEqual([B, A])
  })

  it('treats an address behind a Cloudflare check as worse than a clean slower one', () => {
    expect(orderAddresses(links, known({ [A]: stat({ ms: 100, challenged: true }), [B]: stat({ ms: 2000 }) }))).toEqual([B, A, C])
  })

  it('stays on a cleared address behind a check rather than ask a person to pass another one for a few ms', () => {
    const health = known({ [A]: stat({ ms: 900, challenged: true }), [B]: stat({ ms: 100, challenged: true }) }, A)
    expect(orderAddresses([A, B], health)).toEqual([A, B])
  })

  it('puts an address nothing is known about behind the ones known to work, even behind a check', () => {
    expect(orderAddresses(links, known({ [B]: stat({ ms: 4000 }), [C]: stat({ ms: 100, challenged: true }) }))).toEqual([B, C, A])
  })

  it('puts addresses that failed last, even when they were fast', () => {
    expect(orderAddresses(links, known({ [A]: stat({ ms: 50, failures: 1 }), [B]: stat({ ms: 3000 }) }, A))).toEqual([B, C, A])
  })
})

describe('addressesToTry', () => {
  const links = [A, B, C]

  it('has no trial of another address on a site nothing is known about', () => {
    expect(addressesToTry(links, freshHealth(), T0)).toEqual({ urls: [A, B, C], probe: null })
  })

  it('tries an address nothing is known about once the preferred one has been measured', () => {
    const health = known({ [A]: stat({ ms: 200, triedAt: hoursAgo(0.1) }) }, A)
    expect(addressesToTry(links, health, T0)).toEqual({ urls: [B, A, C], probe: B })
  })

  it('asks a slower address again once a day has passed, not before', () => {
    const due = known({ [A]: stat({ ms: 200 }), [B]: stat({ ms: 900, triedAt: hoursAgo(25) }), [C]: stat({ ms: 900, triedAt: hoursAgo(1.5) }) }, A)
    expect(addressesToTry(links, due, T0)).toEqual({ urls: [B, A, C], probe: B })
    const early = known({ [A]: stat({ ms: 200 }), [B]: stat({ ms: 900, triedAt: hoursAgo(23) }), [C]: stat({ ms: 900, triedAt: hoursAgo(23) }) }, A)
    expect(addressesToTry(links, early, T0)).toEqual({ urls: [A, B, C], probe: null })
  })

  it('looks at a failed address again after a day, with the preferred one as the fallback', () => {
    const health = known({ [A]: stat({ ms: 200 }), [B]: stat({ failures: 2, triedAt: hoursAgo(30) }), [C]: stat({ ms: 800, triedAt: hoursAgo(5) }) }, A)
    expect(addressesToTry(links, health, T0)).toEqual({ urls: [B, A, C], probe: B })
  })

  it('spends one trial per site per hour, whichever address it is', () => {
    const health = known({ [A]: stat({ ms: 200 }), [B]: stat({ ms: 900, triedAt: hoursAgo(40) }), [C]: stat({ ms: 900, triedAt: hoursAgo(0.5) }) }, A)
    expect(addressesToTry(links, health, T0).probe).toBeNull()
  })

  it('makes no trial while the preferred address itself is failing: every address is tried in turn', () => {
    const health = known({ [A]: stat({ failures: 1 }), [B]: stat({ failures: 1, triedAt: hoursAgo(30) }), [C]: stat({ failures: 3, triedAt: hoursAgo(30) }) })
    expect(addressesToTry(links, health, T0).probe).toBeNull()
  })
})

describe('what a round teaches about its addresses', () => {
  it('starts an average with the first time and moves it a third of the way with each later one', () => {
    let h = applyTrials(freshHealth(), [A], [{ url: A, ms: 1000 }], T0)
    expect(h.addresses[A]).toMatchObject({ ms: 1000, challenged: false, failures: 0, triedAt: new Date(T0).toISOString() })
    h = applyTrials(h, [A], [{ url: A, ms: 400 }], T0)
    expect(h.addresses[A]!.ms).toBe(820)
  })

  it('counts failures in a row, and one answer clears them', () => {
    let h = applyTrials(freshHealth(), [A], [{ url: A, failed: true }], T0)
    h = applyTrials(h, [A], [{ url: A, failed: true }], T0)
    expect(h.addresses[A]).toMatchObject({ failures: 2, ms: null })
    h = applyTrials(h, [A], [{ url: A, ms: 300 }], T0)
    expect(h.addresses[A]).toMatchObject({ failures: 0, ms: 300 })
  })

  it('remembers a check; an answer without one clears it again', () => {
    let h = applyTrials(freshHealth(), [A], [{ url: A, ms: 300, challenged: true }], T0)
    expect(h.addresses[A]!.challenged).toBe(true)
    h = applyTrials(h, [A], [{ url: A, ms: 300 }], T0)
    expect(h.addresses[A]!.challenged).toBe(false)
  })

  it('a check seen without an answer is no failure and leaves the time alone', () => {
    let h = applyTrials(freshHealth(), [A], [{ url: A, ms: 300 }], T0)
    h = applyTrials(h, [A], [{ url: A, challenged: true }], T0 + 1000)
    expect(h.addresses[A]).toMatchObject({ challenged: true, failures: 0, ms: 300 })
  })

  it('forgets addresses the definition no longer lists', () => {
    const h = applyTrials(known({ [B]: stat({ ms: 5 }) }), [A], [{ url: A, ms: 1 }], T0)
    expect(Object.keys(h.addresses)).toEqual([A])
  })
})

describe('workingAfter', () => {
  const links = [A, B]
  it('is the address that answered, when it was the plan', () => {
    expect(workingAfter(known({ [A]: stat({ ms: 100 }), [B]: stat({ ms: 100 }) }, A), links, B, false)).toBe(B)
  })

  it('keeps the earlier address when a trial answered no better', () => {
    expect(workingAfter(known({ [A]: stat({ ms: 300 }), [B]: stat({ ms: 280 }) }, A), links, B, true)).toBe(A)
  })

  it('adopts the trial address when it is markedly faster', () => {
    expect(workingAfter(known({ [A]: stat({ ms: 2000 }), [B]: stat({ ms: 200 }) }, A), links, B, true)).toBe(B)
  })
})

describe('failure and recovery', () => {
  it('stays enabled until the third failed round in a row', () => {
    let h = freshHealth()
    for (let round = 1; round < FAILED_ROUNDS_BEFORE_DISABLE; round++) {
      h = recordFailure(h, 'timeout', T0)
      expect(isDisabled(h, T0)).toBe(false)
    }
    h = recordFailure(h, 'timeout', T0)
    expect(isDisabled(h, T0)).toBe(true)
    expect(h.lastError).toBe('timeout')
    expect(Date.parse(h.disabledUntil!) - T0).toBe(BASE_COOLDOWN_MS)
  })

  it('is probed again once the cool-down has passed', () => {
    let h = freshHealth()
    for (let i = 0; i < FAILED_ROUNDS_BEFORE_DISABLE; i++) h = recordFailure(h, 'x', T0)
    expect(isDisabled(h, T0 + BASE_COOLDOWN_MS - 1)).toBe(true)
    expect(isDisabled(h, T0 + BASE_COOLDOWN_MS)).toBe(false)
  })

  it('doubles the cool-down for each failed probe, up to six hours', () => {
    expect(cooldownMs(FAILED_ROUNDS_BEFORE_DISABLE)).toBe(BASE_COOLDOWN_MS)
    expect(cooldownMs(FAILED_ROUNDS_BEFORE_DISABLE + 1)).toBe(2 * BASE_COOLDOWN_MS)
    expect(cooldownMs(FAILED_ROUNDS_BEFORE_DISABLE + 2)).toBe(4 * BASE_COOLDOWN_MS)
    expect(cooldownMs(FAILED_ROUNDS_BEFORE_DISABLE + 40)).toBe(MAX_COOLDOWN_MS)
  })

  it('one success resets the count, clears the cool-down and remembers the address', () => {
    let h = freshHealth()
    for (let i = 0; i < 5; i++) h = recordFailure(h, 'x', T0)
    h = recordSuccess(h, 'https://b.test/', T0 + 1)
    expect(h).toMatchObject({ consecutiveFailures: 0, disabledUntil: null, workingUrl: 'https://b.test/' })
    expect(isDisabled(h, T0 + 1)).toBe(false)
    // and the next failure starts counting from zero again
    expect(isDisabled(recordFailure(h, 'x', T0 + 2), T0 + 2)).toBe(false)
  })
})

describe('health store', () => {
  it('returns fresh health for an unknown site and round-trips a saved one', () => {
    const store = createHealthStore(createTestDb())
    expect(store.get('yts')).toEqual(freshHealth())
    let h = applyTrials(recordSuccess(freshHealth(), 'https://yts.test/', T0), ['https://yts.test/'], [{ url: 'https://yts.test/', ms: 321, challenged: true }], T0)
    for (let i = 0; i < 3; i++) h = recordFailure(h, 'HTTP 502', T0)
    store.save('yts', h)
    expect(store.get('yts')).toEqual(h)
    store.save('yts', recordSuccess(h, 'https://yts.test/', T0 + 5))
    expect(store.get('yts').consecutiveFailures).toBe(0)
  })
})
