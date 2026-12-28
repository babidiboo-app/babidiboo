import { describe, expect, it } from 'vitest'
import { debridDeps } from '@test/helpers/debrid-harness'
import { fixture, replay, type Replay, type ReplayStep } from '@test/helpers/http'
import { createRealDebrid } from './realdebrid'
import { createKeyRenewer, OAUTH_BASE } from './realdebridToken'

const HOUR = 3_600_000
const renewal = { clientId: 'MINE', clientSecret: 'HUSH', refreshToken: 'R1', expiresAt: HOUR }
const token = (n: number): ReplayStep => ({ url: `${OAUTH_BASE}/token`, method: 'POST', body: { access_token: `K${n}`, refresh_token: `R${n}`, expires_in: 3600 } })
const USER = 'https://api.real-debrid.com/rest/1.0/user'

function setup(steps: ReplayStep[], signedIn = true) {
  const net = replay(steps)
  const { deps, settings } = debridDeps(net, 'realdebrid', 'K1')
  if (signedIn) settings.setDebridKey('K1', renewal)
  let time = 0
  const keys = createKeyRenewer(deps.http, settings, () => time)
  return { net, deps, settings, keys, at: (ms: number) => (time = ms) }
}

const bearer = (net: Replay) => net.requests.map((r) => r.headers?.authorization ?? null)

describe('a Real-Debrid key from its sign-in page', () => {
  it('is used as it is until shortly before it ends, then renewed once for everyone', async () => {
    const s = setup([token(2)])
    const source = s.keys('K1')
    expect(await source.key()).toBe('K1')
    s.at(HOUR - 60_000)
    expect(await Promise.all([source.key(), s.keys('K1').key(), source.key()])).toEqual(['K2', 'K2', 'K2'])
    s.net.assertDone()
    expect(s.settings.secret('debridKey')).toBe('K2')
    expect(s.settings.debridRenewal()).toMatchObject({ refreshToken: 'R2', clientId: 'MINE' })
  })

  it('is renewed when the service refuses it, and the request is made again', async () => {
    const s = setup([{ url: USER, status: 401, body: fixture('debrid', 'rd-error-bad-token.json') }, token(2), { url: USER, body: fixture('debrid', 'rd-user.json') }])
    expect(await createRealDebrid(s.deps.http, s.keys('K1')).account()).toMatchObject({ username: 'marie' })
    expect(bearer(s.net)).toEqual(['Bearer K1', null, 'Bearer K2'])
  })

  it('does not bring an account back that was disconnected during the renewal', async () => {
    const s = setup([token(2)])
    s.at(HOUR - 60_000)
    const asked = s.keys('K1').key()
    s.settings.setSecret('debridKey', null)
    await asked
    expect(s.settings.secret('debridKey')).toBeNull()
    expect(s.settings.debridRenewal()).toBeNull()
  })
})

it('a pasted key is never renewed', async () => {
  const s = setup([], false)
  s.at(10 * HOUR)
  const source = s.keys('K1')
  expect(await source.key()).toBe('K1')
  expect(await source.renew('K1')).toBeNull()
})

it('changing the service disconnects: key, renewal and account all go', () => {
  const s = setup([])
  s.settings.update({ debrid: { account: { username: 'marie', premiumUntil: null, checkedAt: '2026-10-20T10:00:00Z' } } })
  s.settings.update({ debrid: { service: 'realdebrid' } })
  expect(s.settings.secret('debridKey')).toBe('K1')
  s.settings.update({ debrid: { service: 'alldebrid' } })
  expect(s.settings.secret('debridKey')).toBeNull()
  expect(s.settings.debridRenewal()).toBeNull()
  expect(s.settings.get().debrid.account).toBeNull()
})
