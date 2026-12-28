// What Auto does when the copy it ranks first does not state its format in its name (an "unsure" copy).
// Pure, so the rules read in one place and are tested without a search (SPEC › When the format is unsure).
import type { GrabFormat, UnsureChoice } from '@shared/types'

export type UnsureDecision =
  /** Take the best copy, unsure or not. */
  | 'best'
  /** Take the best copy whose name states its format (nothing at all when there is none). */
  | 'confirmed'
  /** Stop and let the person choose; nothing is queued yet. */
  | 'ask'

/**
 * Video: the answer in force for one run: the one just given in the window, else the remembered setting
 * ('ask' = nothing remembered). Music has only the one just given.
 */
export const answerFor = (remembered: UnsureChoice, given: GrabFormat | undefined): GrabFormat | undefined =>
  given ?? (remembered === 'ask' ? undefined : remembered)

/**
 * - The best copy is confirmed: take it, nobody is asked.
 * - It is unsure and there is an answer: follow it.
 * - It is unsure, no answer, and a person is there to give one: ask.
 * - It is unsure, no answer, nobody there (`attended` false): never wait. Take the confirmed copy, or none.
 */
export function decideUnsure(input: { bestIsUnsure: boolean; answer: GrabFormat | undefined; attended: boolean }): UnsureDecision {
  if (!input.bestIsUnsure) return 'best'
  if (input.answer !== undefined) return input.answer
  return input.attended ? 'ask' : 'confirmed'
}
