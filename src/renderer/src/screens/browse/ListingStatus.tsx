import { useTranslation } from 'react-i18next'
import type { Listing } from './useListing'

/** "Looking…" while the list loads, or the plain failure sentence with Try again. */
export function ListingStatus({ state, onRetry }: { state: Exclude<Listing<unknown>, { kind: 'ready' }>; onRetry(): void }) {
  const { t } = useTranslation('browse')
  if (state.kind === 'loading') {
    return (
      <p className="empty" role="status">
        {t('loading')}
      </p>
    )
  }
  return (
    <div className="stat" role="alert">
      <p>{state.text}</p>
      <button className="btn" onClick={onRetry}>
        {t('retry')}
      </button>
    </div>
  )
}
