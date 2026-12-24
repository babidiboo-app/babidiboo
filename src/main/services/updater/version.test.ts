import { describe, expect, it } from 'vitest'
import { compareVersions, isNewer, parseVersion } from './version'

describe('parseVersion', () => {
  it('reads numbers, a leading v, pre-release and build metadata', () => {
    expect(parseVersion('1.2.3')).toEqual({ major: 1, minor: 2, patch: 3, pre: [] })
    expect(parseVersion('v10.0.7')).toMatchObject({ major: 10, minor: 0, patch: 7 })
    expect(parseVersion('1.0.0-beta.2')?.pre).toEqual(['beta', '2'])
    expect(parseVersion('1.0.0+build.5')?.pre).toEqual([])
  })

  it.each(['', '1', '1.2', '1.2.3.4', 'latest', '1.2.x', '01a.2.3', '1.2.3-'])('rejects %j', (text) => {
    expect(parseVersion(text)).toBeNull()
  })
})

describe('compareVersions', () => {
  it('orders by major, then minor, then patch, numerically (not as text)', () => {
    expect(compareVersions('2.0.0', '1.9.9')).toBeGreaterThan(0)
    expect(compareVersions('1.10.0', '1.9.0')).toBeGreaterThan(0)
    expect(compareVersions('1.0.10', '1.0.9')).toBeGreaterThan(0)
    expect(compareVersions('0.0.1', '0.0.1')).toBe(0)
    expect(compareVersions('1.0.0', '1.0.1')).toBeLessThan(0)
  })

  it('follows the semver pre-release ladder', () => {
    const ladder = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0']
    for (let i = 0; i < ladder.length - 1; i++) {
      expect(compareVersions(ladder[i]!, ladder[i + 1]!)).toBeLessThan(0)
      expect(compareVersions(ladder[i + 1]!, ladder[i]!)).toBeGreaterThan(0)
    }
  })

  it('ignores a v prefix and build metadata', () => {
    expect(compareVersions('v1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('1.2.3+a', '1.2.3+b')).toBe(0)
  })

  it('throws on something that is not a version', () => {
    expect(() => compareVersions('nope', '1.0.0')).toThrow()
    expect(() => compareVersions('1.0.0', '1.0')).toThrow()
  })
})

describe('isNewer', () => {
  it('is true only for a strictly higher version', () => {
    expect(isNewer('0.2.0', '0.1.9')).toBe(true)
    expect(isNewer('0.1.0', '0.1.0')).toBe(false)
    expect(isNewer('0.1.0', '0.2.0')).toBe(false)
  })

  it('does not offer a pre-release over its own release, but does over an older release', () => {
    expect(isNewer('1.0.0-rc.1', '1.0.0')).toBe(false)
    expect(isNewer('1.1.0-rc.1', '1.0.0')).toBe(true)
    expect(isNewer('1.0.0', '1.0.0-rc.1')).toBe(true)
  })

  it('never calls a malformed version newer', () => {
    expect(isNewer('garbage', '1.0.0')).toBe(false)
    expect(isNewer('2.0.0', 'garbage')).toBe(false)
  })
})
