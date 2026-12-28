import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { Settings } from '@shared/types'
import { PixelIcon } from '../../../components/PixelIcon'
import type { DebridKey } from './useDebridKey'

/** "Premium until 3 March" (the year only when it is not this one). */
export function formatDate(iso: string, language: string): string {
  const date = new Date(`${iso.slice(0, 10)}T00:00:00Z`)
  const sameYear = date.getUTCFullYear() === new Date().getUTCFullYear()
  return new Intl.DateTimeFormat(language, {
    timeZone: 'UTC',
    day: 'numeric',
    month: 'long',
    ...(sameYear ? {} : { year: 'numeric' })
  }).format(date)
}

/** The key box with its Check button, and what the service answered. */
export function DebridKeyForm({ service, debrid }: { service: Settings['debrid']['service']; debrid: DebridKey }) {
  const { t, i18n } = useTranslation('settings')
  const serviceName = t(`download.services.${service}`)
  const { view } = debrid
  const submit = (e: FormEvent) => {
    e.preventDefault()
    void debrid.check()
  }
  return (
    <>
      <form className="line" onSubmit={submit}>
        <label className="l" htmlFor="debrid-key">
          {t('download.key')}
        </label>
        <input
          id="debrid-key"
          className="field"
          autoComplete="off"
          spellCheck={false}
          value={debrid.value}
          placeholder={view.kind === 'ok' ? t('download.keySaved') : t('download.keyPlaceholder')}
          onChange={(e) => debrid.setValue(e.target.value)}
        />
        {view.kind === 'ok' ? (
          <span className="keyok" role="img" aria-label={t('download.keyChecked')} title={t('download.keyChecked')}>
            <PixelIcon name="check" size={22} />
          </span>
        ) : (
          <button
            type="submit"
            className="btn sm"
            disabled={view.kind === 'checking' || debrid.value.trim() === ''}
            data-tip={t('tips.check')}
          >
            {view.kind === 'checking' ? t('download.checking') : t('download.check')}
          </button>
        )}
      </form>
      {view.kind === 'ok' ? (
        <div className="okline" role="status">
          {view.premiumUntil
            ? t('download.connected', {
                service: serviceName,
                user: view.username,
                date: formatDate(view.premiumUntil, i18n.language)
              })
            : t('download.connectedNoEnd', { service: serviceName, user: view.username })}
        </div>
      ) : null}
      {view.kind === 'fail' ? (
        <div className="okline bad" role="alert">
          {t(`download.fail.${view.reason}`, { service: serviceName })}
        </div>
      ) : null}
    </>
  )
}
