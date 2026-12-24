import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { call } from '../../../lib/babi'
import { useReport } from '../report'
import { Group } from './Group'

/** Settings block: wipes the past searches of all three tabs at once (each search box removes one at a time). */
export function SearchHistorySection() {
  const { t } = useTranslation('settings')
  const report = useReport()
  const [busy, setBusy] = useState(false)
  const [cleared, setCleared] = useState(false)

  const clear = async () => {
    setBusy(true)
    try {
      await call('searchHistory.clear')
      setCleared(true)
    } catch (e) {
      report(e)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Group title={t('history.title')}>
      <p className="help">{t('history.help')}</p>
      <div className="btns">
        <button type="button" className="btn" disabled={busy} onClick={() => void clear()}>
          {t('history.clear')}
        </button>
        <span aria-live="polite" className="mute">
          {cleared ? t('history.cleared') : ''}
        </span>
      </div>
    </Group>
  )
}
