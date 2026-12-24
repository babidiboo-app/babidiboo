import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { ZlibraryStatus } from '@shared/types'
import { call } from '../../../lib/babi'
import { useReport } from '../report'
import { Group } from './Group'
import { HowToButton } from './HowToWindow'
import { SwitchRow } from './SwitchRow'
import type { SectionProps } from './types'
import { ZlibraryLoginForm, type ZlibraryFields } from './ZlibraryLoginForm'

const NOTHING_TYPED: ZlibraryFields = { email: '', password: '' }

/** The login, or who is logged in with today's count and "Log out". Setup shows this alone; Settings adds its switch. */
export function ZlibraryAccount({ heading, children }: { heading?: 'h3'; children?: ReactNode }) {
  const { t } = useTranslation('settings')
  const report = useReport()
  const [status, setStatus] = useState<ZlibraryStatus | null>(null)
  const [values, setValues] = useState(NOTHING_TYPED)
  const [leaving, setLeaving] = useState(false)

  useEffect(() => {
    let live = true
    call('zlibrary.status').then((s) => live && setStatus(s), report)
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const logOut = async () => {
    setLeaving(true)
    try {
      await call('zlibrary.logout')
      setStatus({ loggedIn: false })
    } catch (error) {
      report(error)
    } finally {
      setLeaving(false)
    }
  }

  return (
    <Group title={t('zlibrary.title')} heading={heading} sign={<span className="chip">{t('optional')}</span>}>
      <p className="help">{t('zlibrary.help')}</p>
      {status?.loggedIn ? (
        <>
          <div className="okline" role="status">
            {t('zlibrary.loggedInAs', { email: status.email })}
          </div>
          {status.today !== null && status.perDay !== null ? (
            <p className="help">{t('zlibrary.today', { today: status.today, perDay: status.perDay })}</p>
          ) : null}
          <div className="btns">
            <button type="button" className="btn sm" disabled={leaving} onClick={() => void logOut()}>
              {t('zlibrary.logOut')}
            </button>
          </div>
        </>
      ) : (
        <ZlibraryLoginForm
          values={values}
          onChange={setValues}
          onLoggedIn={(next) => {
            setValues(NOTHING_TYPED)
            setStatus(next)
          }}
          howTo={() => <HowToButton id="zlibrary" />}
        />
      )}
      {children}
    </Group>
  )
}

export function ZlibrarySection({ settings, onPatch }: SectionProps) {
  const { t } = useTranslation('settings')
  return (
    <ZlibraryAccount>
      <SwitchRow
        label={t('zlibrary.ask')}
        tip={t('tips.zlibraryAsk')}
        checked={settings.books.askZlibraryLogin}
        onChange={(askZlibraryLogin) => onPatch({ books: { askZlibraryLogin } })}
      />
    </ZlibraryAccount>
  )
}
