import { describe, expect, it } from 'vitest'
import { answerFor, decideUnsure } from './unsure'

describe('decideUnsure', () => {
  it('a confirmed best copy is taken without asking, whatever the answer or who is there', () => {
    for (const answer of [undefined, 'best', 'confirmed'] as const) {
      for (const attended of [true, false]) {
        expect(decideUnsure({ bestIsUnsure: false, answer, attended })).toBe('best')
      }
    }
  })

  it('an unsure best copy with no answer asks, when a person is there', () => {
    expect(decideUnsure({ bestIsUnsure: true, answer: undefined, attended: true })).toBe('ask')
  })

  it('an unsure best copy follows the answer, either way', () => {
    expect(decideUnsure({ bestIsUnsure: true, answer: 'best', attended: true })).toBe('best')
    expect(decideUnsure({ bestIsUnsure: true, answer: 'confirmed', attended: true })).toBe('confirmed')
  })

  it('with nobody there it never waits: the remembered answer, else the confirmed copy', () => {
    expect(decideUnsure({ bestIsUnsure: true, answer: 'best', attended: false })).toBe('best')
    expect(decideUnsure({ bestIsUnsure: true, answer: 'confirmed', attended: false })).toBe('confirmed')
    expect(decideUnsure({ bestIsUnsure: true, answer: undefined, attended: false })).toBe('confirmed')
  })
})

describe('answerFor', () => {
  it('the answer just given wins, else the remembered one, "ask" remembers nothing', () => {
    expect(answerFor('ask', undefined)).toBeUndefined()
    expect(answerFor('best', undefined)).toBe('best')
    expect(answerFor('confirmed', undefined)).toBe('confirmed')
    expect(answerFor('confirmed', 'best')).toBe('best')
    expect(answerFor('ask', 'confirmed')).toBe('confirmed')
  })
})
