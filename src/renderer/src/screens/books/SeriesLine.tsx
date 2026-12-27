import { useTranslation } from 'react-i18next'
import type { SeriesPlace } from '@shared/types'

/** "Volume 1 of The Lord of the Rings": what tells a volume from the book holding the whole story. */
export function SeriesLine({ place }: { place: SeriesPlace | null }) {
  const { t } = useTranslation('books')
  if (!place) return null
  const { name, from, to, whole } = place
  return <p className="vol">{t(whole ? 'place.whole' : from === to ? 'place.one' : 'place.some', { name, from, to })}</p>
}
