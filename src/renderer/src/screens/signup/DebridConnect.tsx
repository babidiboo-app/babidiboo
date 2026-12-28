// The connected debrid account, and the way back to it while someone looks for another one.
import { useTranslation } from 'react-i18next'
import type { DebridServiceId } from '@shared/types'
import { formatDate } from '../settings/sections/DebridKeyForm'
import type { DebridKey } from '../settings/sections/useDebridKey'
import './signup.css'

export function KeepAccountLink({ debrid }: { debrid: DebridKey }) {
  const { t } = useTranslation('signup')
  if (!debrid.switching || !debrid.connected) return null
  return (
    <button type="button" className="link" onClick={() => debrid.setSwitching(false)}>
      {t('account.keep')}
    </button>
  )
}

/** The account in use, as one row. */
export function DebridAccountRow({ service, debrid }: { service: DebridServiceId; debrid: DebridKey }) {
  const { t, i18n } = useTranslation('signup')
  const until = debrid.view.kind === 'ok' ? debrid.view.premiumUntil : null
  return (
    <div className="su-choice" role="status">
      <span>
        <b className="ok">✓ {t(`sites.${service}`)}</b>
        <small>{until ? t('account.until', { date: formatDate(until, i18n.language) }) : t('account.noEnd')}</small>
      </span>
      <button type="button" className="btn sm" onClick={() => debrid.setSwitching(true)}>
        {t('account.another')}
      </button>
    </div>
  )
}
