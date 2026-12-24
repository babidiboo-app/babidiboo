import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ZlibraryLogin, ZlibraryStatus } from '@shared/types'
import { call } from '../../../lib/babi'
import { reportError } from '../../../lib/reportError'

export interface ZlibraryFields {
  email: string
  password: string
}

type LoginFailure = Extract<ZlibraryLogin, { ok: false }>['reason']

interface Props {
  values: ZlibraryFields
  onChange(values: ZlibraryFields): void
  onLoggedIn(status: ZlibraryStatus): void
  /** The "I don't know what to do" button: each place opens its window its own way. */
  howTo(busy: boolean): ReactNode
  /** Buttons beside "Log in"; with them the row sits at the end, as in every window. */
  children?: ReactNode
}

/** The Z-Library login, the same in the daily-limit window, in Settings and in setup. The password goes to main once and is not kept. */
export function ZlibraryLoginForm({ values, onChange, onLoggedIn, howTo, children }: Props) {
  const { t } = useTranslation('settings')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<LoginFailure | null>(null)
  const live = useRef(true)
  useEffect(() => {
    live.current = true
    return () => {
      live.current = false
    }
  }, [])

  const email = values.email.trim()
  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy || email === '' || values.password === '') return
    setBusy(true)
    setFailure(null)
    try {
      const result = await call('zlibrary.login', { email, password: values.password })
      if (!live.current) return
      if (result.ok) onLoggedIn(result.status)
      else setFailure(result.reason)
    } catch (error) {
      reportError(error, 'zlibrary.login')
      if (live.current) setFailure('unreachable')
    } finally {
      if (live.current) setBusy(false)
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)}>
      <div className="line">
        <label className="l" htmlFor="zlibrary-email">
          {t('zlibrary.email')}
        </label>
        <input
          id="zlibrary-email"
          className="field"
          type="email"
          autoComplete="off"
          spellCheck={false}
          data-autofocus
          value={values.email}
          onChange={(e) => onChange({ ...values, email: e.target.value })}
        />
      </div>
      <div className="line">
        <label className="l" htmlFor="zlibrary-password">
          {t('zlibrary.password')}
        </label>
        <input
          id="zlibrary-password"
          className="field"
          type="password"
          autoComplete="off"
          value={values.password}
          onChange={(e) => onChange({ ...values, password: e.target.value })}
        />
      </div>
      {failure ? (
        <div className="okline bad" role="alert">
          {t(`zlibrary.fail.${failure}`)}
        </div>
      ) : null}
      <div className="btns">{howTo(busy)}</div>
      <div className={children ? 'btns end' : 'btns'}>
        {children}
        <button type="submit" className={children ? 'btn pri' : 'btn'} disabled={busy || email === '' || values.password === ''}>
          {busy ? t('zlibrary.loggingIn') : t('zlibrary.logIn')}
        </button>
      </div>
    </form>
  )
}
