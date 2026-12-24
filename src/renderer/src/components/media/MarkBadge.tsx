import { useTranslation } from 'react-i18next'
import type { Mark } from '@shared/types'
import { PixelIcon } from '../PixelIcon'

interface Props {
  mark: Mark
  /** Release date still ahead: reads "Not out yet" and wins over any mark. */
  notOut?: boolean
}

/** "Downloaded" / "Partly downloaded" / "Not out yet". Nothing at all when there is no mark. */
export function MarkBadge({ mark, notOut = false }: Props) {
  const { t } = useTranslation()
  if (notOut) return <span className="mark soon">{t('marks.notOut')}</span>
  if (mark === 'downloaded')
    return (
      <span className="mark dl">
        <PixelIcon name="check" size={12} />
        {t('marks.downloaded')}
      </span>
    )
  if (mark === 'partly')
    return (
      <span className="mark part">
        <PixelIcon name="half" size={12} />
        {t('marks.partly')}
      </span>
    )
  return null
}
