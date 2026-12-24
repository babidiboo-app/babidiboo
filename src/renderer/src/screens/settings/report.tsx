// One place where a failed call becomes a plain sentence. The screen or wizard that owns the form
// provides `report`; sections call it and never show raw error text.
import { createContext, useContext, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { isAppError } from '@shared/errors'
import { reportError } from '../../lib/reportError'

export const ReportContext = createContext<(error: unknown) => void>(() => undefined)

export const useReport = () => useContext(ReportContext)

/** Plain-language sentence for a failed call (keys live in common:errors). */
export function useErrorText(): (error: unknown) => string {
  const { t } = useTranslation()
  return (error) => {
    reportError(error)
    if (isAppError(error)) {
      if (error.code === 'NETWORK') return t('errors.network')
      if (error.code === 'SERVICE_BUSY') return t('errors.busy')
      if (error.code === 'NOT_IMPLEMENTED') return t('errors.notBuilt')
    }
    return t('errors.generic')
  }
}

/**
 * Holds the last failure as a plain sentence and lets everything inside report into it, hooks
 * included (a hook above the provider would only see the do-nothing default).
 */
export function ErrorScope({ children }: { children(error: string | null, clearError: () => void): ReactNode }) {
  const errorText = useErrorText()
  const [error, setError] = useState<string | null>(null)
  return <ReportContext.Provider value={(e) => setError(errorText(e))}>{children(error, () => setError(null))}</ReportContext.Provider>
}
