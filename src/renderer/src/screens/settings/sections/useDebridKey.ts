import { useEffect, useRef, useState } from 'react'
import { isAppError } from '@shared/errors'
import type { DebridServiceId, Settings } from '@shared/types'
import { call, on } from '../../../lib/babi'

export type KeyView =
  | { kind: 'idle' }
  | { kind: 'checking' }
  | { kind: 'ok'; username: string; premiumUntil: string | null }
  | { kind: 'fail'; reason: 'badKey' | 'expired' | 'network' | 'error' }

type Stored = { kind: 'idle' } | ({ service: DebridServiceId } & Exclude<KeyView, { kind: 'idle' }>)

export interface DebridKey {
  /** What the user typed. The key is never read back from main, so after a restart this is empty. */
  value: string
  setValue(value: string): void
  /** What to show for the service chosen right now. */
  view: KeyView
  /** The key for the chosen service has been checked and works. */
  connected: boolean
  /** The user is choosing another account; the connected one stays until the new one works. */
  switching: boolean
  setSwitching(on: boolean): void
  check(): Promise<void>
}

/**
 * The debrid key box: type, check at once, show who we are connected as. Editing the key or
 * switching service takes the green tick away again; a key checked for the other service never
 * counts for this one. An account connected in the sign-up window shows up here too, and
 * `onConnected` names its service, which a draft may not hold yet.
 */
export function useDebridKey(settings: Settings, onConnected?: (service: DebridServiceId) => void): DebridKey {
  const service = settings.debrid.service
  const [value, setValueState] = useState('')
  const [stored, setStored] = useState<Stored>(() => {
    const account = settings.debrid.account
    return account
      ? { kind: 'ok', service, username: account.username, premiumUntil: account.premiumUntil }
      : { kind: 'idle' }
  })
  const [switching, setSwitching] = useState(false)
  const latest = useRef(0)
  const seen = useRef(settings.debrid.account?.checkedAt)
  const connected = useRef(onConnected)
  connected.current = onConnected

  useEffect(
    () =>
      on('settings.changed', ({ debrid: { service: connectedTo, account } }) => {
        if (account?.checkedAt === seen.current) return
        seen.current = account?.checkedAt
        if (!account) return setStored((s) => (s.kind === 'ok' ? { kind: 'idle' } : s))
        latest.current++
        setSwitching(false)
        connected.current?.(connectedTo)
        setStored({ kind: 'ok', service: connectedTo, username: account.username, premiumUntil: account.premiumUntil })
      }),
    []
  )

  const view: KeyView = stored.kind !== 'idle' && stored.service === service ? stored : { kind: 'idle' }

  return {
    value,
    view,
    connected: view.kind === 'ok',
    switching,
    setSwitching,
    setValue(next) {
      latest.current++
      setValueState(next)
      setStored({ kind: 'idle' })
    },
    async check() {
      const apiKey = value.trim()
      if (!apiKey) return
      const run = ++latest.current
      setStored({ kind: 'checking', service })
      try {
        const res = await call('debrid.checkKey', { service, apiKey })
        if (run !== latest.current) return
        if (res.ok) setSwitching(false)
        setStored(
          res.ok
            ? { kind: 'ok', service, username: res.username ?? '', premiumUntil: res.premiumUntil ?? null }
            : { kind: 'fail', service, reason: res.reason ?? 'badKey' }
        )
      } catch (error) {
        if (run !== latest.current) return
        setStored({ kind: 'fail', service, reason: isAppError(error) && error.code === 'NETWORK' ? 'network' : 'error' })
      }
    }
  }
}
