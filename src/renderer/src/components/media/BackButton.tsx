import { useTranslation } from 'react-i18next'
import { useNav } from '../../app/nav'

interface Props {
  /** Screen name to go back to; names it from common:back.places. */
  place: string
  /** Names the place itself (a movie title) instead of the generic wording. */
  name?: string
}

export function BackButton({ place, name }: Props) {
  const { t } = useTranslation()
  const nav = useNav()
  const label = name ?? t(`back.places.${place}`, { defaultValue: place })
  return (
    <div className="bar-top">
      <button className="btn sm" title={t('back.tip')} onClick={nav.back}>
        <span aria-hidden="true">{'\u25c0 '}</span>
        {t('back.to', { place: label })}
      </button>
    </div>
  )
}
