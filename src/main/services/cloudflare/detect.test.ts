import { describe, expect, it } from 'vitest'
import { fixture } from '@test/helpers/http'
import { challengeKind, isCloudflareChallenge, looksLikeChallengePage } from './detect'

const challenge = fixture('indexers', 'cloudflare-challenge.html')

describe('isCloudflareChallenge', () => {
  it('recognises the recorded 403 check page', () => {
    expect(isCloudflareChallenge(403, { 'content-type': 'text/html' }, challenge)).toBe(true)
    expect(isCloudflareChallenge(503, {}, challenge)).toBe(true)
  })

  it('trusts the cf-mitigated header whatever the body is', () => {
    expect(isCloudflareChallenge(403, { 'cf-mitigated': 'challenge' }, '')).toBe(true)
    expect(isCloudflareChallenge(200, { 'cf-mitigated': 'Challenge' }, '<html></html>')).toBe(true)
  })

  it('does not call a normal page a challenge, even one that mentions Cloudflare', () => {
    expect(isCloudflareChallenge(200, {}, '<html><title>Results</title><p>Protected by Cloudflare. challenge-platform</p></html>')).toBe(false)
    expect(isCloudflareChallenge(200, {}, challenge)).toBe(false)
  })

  it('does not treat a plain 403 or 500 as a challenge', () => {
    expect(isCloudflareChallenge(403, {}, '<html>Forbidden</html>')).toBe(false)
    expect(isCloudflareChallenge(500, {}, challenge)).toBe(false)
  })
})

describe('looksLikeChallengePage / challengeKind', () => {
  it('finds the check page by its markers', () => {
    expect(looksLikeChallengePage(challenge)).toBe(true)
    expect(looksLikeChallengePage('<title>Just a moment...</title>')).toBe(true)
    expect(looksLikeChallengePage('<title>Torrents</title>')).toBe(false)
  })

  it('does not take a normal page for a check just because Cloudflare injected its script into it', () => {
    expect(looksLikeChallengePage('<html><title>Torrents</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></html>')).toBe(false)
  })

  it('reads the kind of check from the page', () => {
    expect(challengeKind("window._cf_chl_opt = { cType: 'interactive' }")).toBe('interactive')
    expect(challengeKind('window._cf_chl_opt = { cType: "managed" }')).toBe('managed')
    expect(challengeKind("window._cf_chl_opt = { cType: 'non-interactive' }")).toBe('non-interactive')
    expect(challengeKind('<title>Just a moment...</title>')).toBeNull()
    expect(challengeKind("cType: 'something-new'")).toBeNull()
  })
})
