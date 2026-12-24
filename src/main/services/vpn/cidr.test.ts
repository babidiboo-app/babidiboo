import { describe, expect, it } from 'vitest'
import { buildRanges, parseIp } from './cidr'

describe('parseIp', () => {
  it('reads IPv4 and IPv6, and takes an IPv4-mapped address for the IPv4 one', () => {
    expect(parseIp('1.2.3.4')).toEqual({ version: 4, value: 0x01020304n })
    expect(parseIp('::1')).toEqual({ version: 6, value: 1n })
    expect(parseIp('2001:db8::1')).toEqual({ version: 6, value: 0x20010db8_0000_0000_0000_0000_0000_0001n })
    expect(parseIp('::ffff:1.2.3.4')).toEqual({ version: 4, value: 0x01020304n })
    expect(parseIp('64:ff9b::1.2.3.4')).toEqual({ version: 6, value: 0x0064ff9b_0000_0000_0000_0000_0102_0304n })
  })

  it('refuses anything that is not an address', () => {
    for (const bad of ['', 'hello', '1.2.3', '1.2.3.256', '1.2.3.4/24', 'fe80::1%eth0', '2001:db8::1::2', '203.0.113.7\n198.51.100.1']) {
      expect(parseIp(bad)).toBeNull()
    }
  })
})

describe('buildRanges', () => {
  const set = buildRanges(['1.2.3.0/24\n# a comment\n10.0.0.0/8 # trailing\n\n8.8.8.8\n', '2001:db8:1::/48\n2a03:1b20::/32\n'])

  it('matches IPv4 inside a range, at its edges, and not outside it', () => {
    expect(set.has('1.2.3.0')).toBe(true)
    expect(set.has('1.2.3.77')).toBe(true)
    expect(set.has('1.2.3.255')).toBe(true)
    expect(set.has('1.2.2.255')).toBe(false)
    expect(set.has('1.2.4.0')).toBe(false)
    expect(set.has('10.200.1.1')).toBe(true)
    expect(set.has('11.0.0.0')).toBe(false)
  })

  it('a bare address is a range of one', () => {
    expect(set.has('8.8.8.8')).toBe(true)
    expect(set.has('8.8.8.9')).toBe(false)
  })

  it('matches IPv6 inside a range, at its edges, and not outside it', () => {
    expect(set.has('2001:db8:1::')).toBe(true)
    expect(set.has('2001:db8:1:ffff:ffff:ffff:ffff:ffff')).toBe(true)
    expect(set.has('2001:db8:2::')).toBe(false)
    expect(set.has('2001:db8:0:ffff:ffff:ffff:ffff:ffff')).toBe(false)
    expect(set.has('2a03:1b20:1234::1')).toBe(true)
    expect(set.has('2a03:1b21::1')).toBe(false)
  })

  it('keeps the two families apart', () => {
    const v4only = buildRanges(['0.0.0.0/0'])
    expect(v4only.has('203.0.113.9')).toBe(true)
    expect(v4only.has('2001:db8::1')).toBe(false)
    const v6only = buildRanges(['::/0'])
    expect(v6only.has('2001:db8::1')).toBe(true)
    expect(v6only.has('203.0.113.9')).toBe(false)
  })

  it('looks an IPv4-mapped IPv6 address up as IPv4', () => {
    expect(set.has('::ffff:1.2.3.4')).toBe(true)
    expect(set.has('::ffff:9.9.9.9')).toBe(false)
  })

  it('handles overlapping and adjacent ranges', () => {
    const overlapping = buildRanges(['10.0.0.0/25\n10.0.0.128/25\n10.0.0.64/26\n192.0.2.0/30'])
    expect(overlapping.has('10.0.0.127')).toBe(true)
    expect(overlapping.has('10.0.0.128')).toBe(true)
    expect(overlapping.has('10.0.1.0')).toBe(false)
    expect(overlapping.has('192.0.2.3')).toBe(true)
    expect(overlapping.has('192.0.2.4')).toBe(false)
  })

  it('skips lines it cannot read and counts the rest', () => {
    const odd = buildRanges(['garbage\n1.2.3.0/33\n1.2.3.0/-1\n1.2.3.0/24/8\n1.2.3.999/24\n::ffff:1.2.3.0/120\n5.6.7.0/24\n'])
    expect(odd.count).toBe(1)
    expect(odd.has('5.6.7.8')).toBe(true)
    expect(odd.has('1.2.3.4')).toBe(false)
  })

  it('says no to something that is not an address', () => {
    expect(set.has('not an address')).toBe(false)
    expect(buildRanges([]).has('1.2.3.4')).toBe(false)
  })
})
