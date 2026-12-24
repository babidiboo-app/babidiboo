// What the person did with each site's "I am human" window since this screen opened, from the
// cloudflare.check events main sends. A search never waits for the person, so a screen that left a
// site out uses this to carry on once the site's check passes (SPEC: Cloudflare checks).
import { useCallback, useEffect, useState } from 'react'
import type { EventMap } from '@shared/ipc/events'
import { on } from './babi'

export type CheckStates = Readonly<Record<string, EventMap['cloudflare.check']['state']>>

export interface Checks {
  /** Last thing that happened to each site's window. A site never seen here has no entry. */
  states: CheckStates
  /** When each site's last state arrived, on checkClock()'s scale. */
  arrived: Readonly<Record<string, number>>
  /** Forget a site's last state (its pass has been acted on); with no site, every state but "window open". */
  forget(site?: string): void
}

// One clock for the whole renderer: a run started on one screen compares against check events heard by another scope.
let clock = 0

/** Now, on the scale of Checks.arrived: a state that arrives after this call is later than it. */
export function checkClock(): number {
  return ++clock
}

export function useChecks(): Checks {
  const [states, setStates] = useState<CheckStates>({})
  const [arrived, setArrived] = useState<Readonly<Record<string, number>>>({})

  useEffect(
    () =>
      on('cloudflare.check', ({ site, state }) => {
        const at = checkClock()
        setStates((s) => ({ ...s, [site]: state }))
        setArrived((a) => ({ ...a, [site]: at }))
      }),
    []
  )

  const forget = useCallback(
    (site?: string) =>
      setStates((s) => {
        const kept = Object.entries(s).filter(([name, state]) => (site === undefined ? state === 'shown' : name !== site))
        return kept.length === Object.keys(s).length ? s : Object.fromEntries(kept)
      }),
    []
  )

  return { states, arrived, forget }
}
