import { useTranslation } from 'react-i18next'

/** Stand-in for a screen whose slice has not landed yet. */
export function Placeholder({ ns }: { ns: string }) {
  const { t } = useTranslation(ns)
  return (
    <div className="pad">
      <header className="ph">
        <div>
          <h1 className="title">{t('title')}</h1>
          <p>{t('sub')}</p>
        </div>
      </header>
      <p className="mute">{t('common:placeholder.building')}</p>
    </div>
  )
}
