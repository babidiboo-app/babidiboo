// A movie or show page's "If you like this": TMDB's recommendations for that title, asked for once the
// page itself is on screen. It says nothing when there are none or they cannot be had: the page is whole without it.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { likeThisPicks } from './likeThisPicks'
import { useRefreshOnDownload } from './useRefreshOnDownload'

interface Props<T extends { tmdbId: number }> {
  /** Names the screen ("movies" or "tv"): its translations and the heading's id. */
  ns: 'movies' | 'tv'
  load(): Promise<T[]>
  /** What the page already shows: itself, the other movies of its collection. */
  shown: readonly number[]
  card(item: T): ReactNode
}

export function LikeThis<T extends { tmdbId: number }>({ ns, load, shown, card }: Props<T>) {
  const { t } = useTranslation(ns)
  const [items, setItems] = useState<T[] | null>(null)
  const [failed, setFailed] = useState(false)
  const latest = useRef(0)

  const reload = async () => {
    const mine = ++latest.current
    try {
      const found = await load()
      if (mine === latest.current) setItems(found)
    } catch {
      // Nothing to say: the section stays hidden, or keeps the cards it already shows.
      if (mine === latest.current) setFailed(true)
    }
  }
  useEffect(() => {
    void reload()
    return () => {
      latest.current++
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Marks change when a download ends; main keeps TMDB's answer, so this asks nothing outside.
  useRefreshOnDownload(() => void reload())

  if (!items) {
    return failed ? null : (
      <p className="hintline" role="status">
        {t('likeThisLoading')}
      </p>
    )
  }
  const picked = likeThisPicks(items, shown)
  if (picked.length === 0) return null
  return (
    <section aria-labelledby={`${ns}-like-this`}>
      {/* First in its section, which would drop the margin every other heading of the page has. */}
      <h2 className="sec" id={`${ns}-like-this`} style={{ marginTop: 24 }}>
        {t('likeThis')}
      </h2>
      <div className="grid">{picked.map(card)}</div>
    </section>
  )
}
