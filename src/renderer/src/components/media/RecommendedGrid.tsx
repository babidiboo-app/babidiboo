// What the Movies and TV tabs show before any search: picks from the latest downloads, or what
// is popular this week when nothing of that kind was downloaded yet.
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Recommended } from '@shared/types'
import { errorText } from './errorText'
import { useRemembered } from './remember'
import { useRefreshOnDownload } from './useRefreshOnDownload'

interface Props<T> {
  /** Names the screen ("movies" or "tv"): its translations and what is remembered across visits. */
  ns: 'movies' | 'tv'
  load(): Promise<Recommended<T>>
  card(item: T): ReactNode
}

export function RecommendedGrid<T>({ ns, load, card }: Props<T>) {
  const { t } = useTranslation(ns)
  const [shown, setShown] = useRemembered<Recommended<T> | null>(`${ns}.recommended`, null)
  const [failed, setFailed] = useState<string | null>(null)
  const latest = useRef(0)

  const reload = useCallback(
    async (quiet: boolean) => {
      const mine = ++latest.current
      if (!quiet) setFailed(null)
      try {
        const found = await load()
        if (mine === latest.current) setShown(found)
      } catch (e) {
        // A quiet refresh that fails leaves the picks already on screen alone.
        if (mine === latest.current && !quiet) setFailed(errorText(t, e))
      }
    },
    [load, setShown, t]
  )

  // Always ask again on arrival (main keeps the answer for a day), quietly when picks are on screen.
  useEffect(() => {
    void reload(shown !== null)
    return () => {
      latest.current++
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useRefreshOnDownload(() => void reload(true))

  if (failed && !shown)
    return (
      <div className="stat" role="alert">
        <p>{failed}</p>
        <button className="btn" onClick={() => void reload(false)}>
          {t('retry')}
        </button>
      </div>
    )
  if (!shown)
    return (
      <p className="empty" role="status">
        {t('recommend.loading')}
      </p>
    )
  if (shown.items.length === 0) return null
  const forYou = shown.basis === 'history'
  return (
    <section aria-labelledby={`${ns}-recommended`}>
      <h2 className="sec" id={`${ns}-recommended`}>
        {t(forYou ? 'recommend.forYou' : 'recommend.popular')}
      </h2>
      <p className="hintline recnote">{t(forYou ? 'recommend.forYouNote' : 'recommend.popularNote')}</p>
      <div className="grid">{shown.items.map(card)}</div>
    </section>
  )
}
