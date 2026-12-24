import type { TFunction } from 'i18next'
import { isAppError } from '@shared/errors'
import { reportError } from '../../lib/reportError'

/** Plain sentence (common:errors.*) for something that went wrong while talking to main. */
export function errorText(t: TFunction, error: unknown): string {
  reportError(error)
  if (isAppError(error)) {
    if (error.code === 'NETWORK') return t('common:errors.network')
    if (error.code === 'SERVICE_BUSY') return t('common:errors.busy')
    if (error.code === 'NOT_IMPLEMENTED') return t('common:errors.notBuilt')
  }
  return t('common:errors.generic')
}
