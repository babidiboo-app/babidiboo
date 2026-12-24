import { describe, expect, it } from 'vitest'
import { DateError, fromTimeAgo, fromUnknown, parseWithLayout } from './dates'

const now = new Date('2026-10-20T12:00:00Z')

describe('parseWithLayout', () => {
  it('reads .NET layouts as UTC when the text has no zone', () => {
    expect(parseWithLayout('2026-03-04 05:06:07', 'yyyy-MM-dd HH:mm:ss')).toBe('2026-03-04T05:06:07.000Z')
  })

  it('reads month names, 12-hour clocks and two-digit years', () => {
    expect(parseWithLayout('Mar 4 2026 5:06 PM', 'MMM d yyyy h:mm tt')).toBe('2026-03-04T17:06:00.000Z')
    expect(parseWithLayout('12/31/25', 'MM/dd/yy')).toBe('2025-12-31T00:00:00.000Z')
  })

  it('honours an explicit zone offset', () => {
    expect(parseWithLayout('2026-03-04 05:00:00 +02:00', 'yyyy-MM-dd HH:mm:ss zzz')).toBe('2026-03-04T03:00:00.000Z')
  })

  it('rewrites Go-style layouts', () => {
    expect(parseWithLayout('2026-03-04 15:30', '2006-01-02 15:04')).toBe('2026-03-04T15:30:00.000Z')
  })

  it('throws DateError when the text does not fit the layout', () => {
    expect(() => parseWithLayout('yesterday-ish', 'yyyy-MM-dd')).toThrow(DateError)
  })
})

describe('fromTimeAgo', () => {
  it('subtracts every unit it finds', () => {
    expect(fromTimeAgo('2 hours 30 minutes ago', now)).toBe('2026-10-20T09:30:00.000Z')
    expect(fromTimeAgo('1 day ago', now)).toBe('2026-10-19T12:00:00.000Z')
    expect(fromTimeAgo('3 weeks ago', now)).toBe('2026-09-29T12:00:00.000Z')
  })

  it('treats "now" as now and rejects non-relative text', () => {
    expect(fromTimeAgo('just now', now)).toBe(now.toISOString())
    expect(() => fromTimeAgo('someday', now)).toThrow(DateError)
    expect(() => fromTimeAgo('3 parsecs ago', now)).toThrow(DateError)
  })
})

describe('fromUnknown', () => {
  it('reads unix seconds and milliseconds', () => {
    expect(fromUnknown('1700000000')).toBe('2023-11-14T22:13:20.000Z')
    expect(fromUnknown('1700000000000')).toBe('2023-11-14T22:13:20.000Z')
  })

  it('reads today / yesterday with a time', () => {
    expect(fromUnknown('Today 03:15 PM', now)).toBe('2026-10-20T15:15:00.000Z')
    expect(fromUnknown('Yesterday, 08:00', now)).toBe('2026-10-19T08:00:00.000Z')
  })

  it('reads a bare time and a year-less date as this year', () => {
    expect(fromUnknown('12:25am', now)).toBe('2026-10-20T00:25:00.000Z')
    expect(fromUnknown('09-14 10:00', now)).toBe('2026-09-14T10:00:00.000Z')
  })

  it('reads relative text and ISO dates, and refuses nonsense', () => {
    expect(fromUnknown('5 days ago', now)).toBe('2026-10-15T12:00:00.000Z')
    expect(fromUnknown('2026-01-02T03:04:05Z')).toBe('2026-01-02T03:04:05.000Z')
    expect(() => fromUnknown('no idea')).toThrow(DateError)
  })
})
