import { describe, expect, it } from 'vitest'
import { openDatabase } from '../../db/database'
import { migrate } from '../../db/migrate'
import { kvIgnoreStore, mayAsk, REMIND_AFTER_MS } from './choices'

describe('mayAsk', () => {
  const now = 5_000_000

  it('asks when nothing was said', () => {
    expect(mayAsk('0.2.0', null, null, now)).toBe(true)
  })

  it('never asks about the ignored version, and asks about any other', () => {
    expect(mayAsk('0.2.0', '0.2.0', null, now + 100 * REMIND_AFTER_MS)).toBe(false)
    expect(mayAsk('0.3.0', '0.2.0', null, now)).toBe(true)
  })

  it('"later" holds that version until its time, not a newer one', () => {
    const later = { version: '0.2.0', until: now + REMIND_AFTER_MS }
    expect(mayAsk('0.2.0', null, later, now)).toBe(false)
    expect(mayAsk('0.2.0', null, later, now + REMIND_AFTER_MS - 1)).toBe(false)
    expect(mayAsk('0.2.0', null, later, now + REMIND_AFTER_MS)).toBe(true)
    expect(mayAsk('0.3.0', null, later, now)).toBe(true)
  })
})

describe('kvIgnoreStore', () => {
  it('keeps the ignored version in the database, the newest choice winning', () => {
    const db = openDatabase(':memory:')
    migrate(db)
    const store = kvIgnoreStore(db)
    expect(store.load()).toBeNull()
    store.save('0.2.0')
    store.save('0.3.0')
    expect(kvIgnoreStore(db).load()).toBe('0.3.0')
  })
})
