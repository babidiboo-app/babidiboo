import { describe, expect, it } from 'vitest'
import { AppError } from '@shared/errors'
import { toMethodFailure } from './failure'

/** What the PoliteClient throws when fetch could not connect: NETWORK over "fetch failed" over the socket's error. */
const unreachable = (code: string) =>
  new AppError('NETWORK', 'Could not reach api.alldebrid.com', {
    cause: new TypeError('fetch failed', { cause: Object.assign(new Error(`${code} api.alldebrid.com`), { code }) })
  })

describe('toMethodFailure', () => {
  it('says the private DNS servers are out of reach, not that the internet dropped, when no DoH server answered', () => {
    expect(toMethodFailure(unreachable('EPRIVATEDNS')).code).toBe('privateDns')
  })

  it('keeps a real dropped connection as a network failure', () => {
    expect(toMethodFailure(unreachable('ECONNRESET')).code).toBe('network')
  })
})
