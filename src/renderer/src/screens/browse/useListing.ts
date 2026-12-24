import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { errorText, useRefreshOnDownload } from '../../components/media'

export type Listing<T> = { kind: 'loading' } | { kind: 'failed'; text: string } | { kind: 'ready'; value: T }

/**
 * Loads a person's or a genre's titles once, and again quietly when a download finishes (so the
 * Downloaded marks catch up). A quiet reload that fails leaves what is on screen alone.
 */
export function useListing<T>(fetch: () => Promise<T>): { state: Listing<T>; reload(): void } {
  const { t } = useTranslation('browse')
  const [state, setState] = useState<Listing<T>>({ kind: 'loading' })
  const latest = useRef(0)
  const current = useRef(fetch)
  current.current = fetch

  const load = useCallback(
    async (quiet: boolean) => {
      const mine = ++latest.current
      if (!quiet) setState({ kind: 'loading' })
      try {
        const value = await current.current()
        if (mine === latest.current) setState({ kind: 'ready', value })
      } catch (e) {
        if (mine === latest.current && !quiet) setState({ kind: 'failed', text: errorText(t, e) })
      }
    },
    [t]
  )
  useEffect(() => {
    void load(false)
  }, [load])
  useRefreshOnDownload(() => void load(true))
  return { state, reload: () => void load(false) }
}
