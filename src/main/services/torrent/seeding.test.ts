import { describe, expect, it } from 'vitest'
import { DAY_MS, hiddenCapBytes, seedLimits } from './seeding'

const base = { hidden: false, downloadedBytes: 1000, uploadedBytes: 0, startedAtMs: 1_000_000 }

describe('seeding limits', () => {
  it('default: uploaded as much as downloaded, or 14 days, whichever comes first', () => {
    expect(seedLimits({ ...base, mode: 'default' })).toEqual({ stopAtUploadedBytes: 1000, stopAtEpochMs: 1_000_000 + 14 * DAY_MS })
  })

  it('hidden folder files seed half as long', () => {
    expect(seedLimits({ ...base, mode: 'default', hidden: true })?.stopAtEpochMs).toBe(1_000_000 + 7 * DAY_MS)
  })

  it('counts what earlier runs of the helper already uploaded, and never goes below zero', () => {
    expect(seedLimits({ ...base, mode: 'default', uploadedBytes: 400 })?.stopAtUploadedBytes).toBe(600)
    expect(seedLimits({ ...base, mode: 'default', uploadedBytes: 5000 })?.stopAtUploadedBytes).toBe(0)
  })

  it('forever and off set no limit at all', () => {
    expect(seedLimits({ ...base, mode: 'forever' })).toBeNull()
    expect(seedLimits({ ...base, mode: 'off' })).toBeNull()
  })

  it('picks the lossless cap only when the user opted into lossless music', () => {
    const seeding = { mode: 'default' as const, hiddenCapLossyGB: 2, hiddenCapLosslessGB: 5 }
    expect(hiddenCapBytes(seeding, false)).toBe(2_000_000_000)
    expect(hiddenCapBytes(seeding, true)).toBe(5_000_000_000)
  })
})
