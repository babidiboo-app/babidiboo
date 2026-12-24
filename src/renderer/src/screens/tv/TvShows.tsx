import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ShowHit } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { errorText, GrabScope, RecommendedGrid, SearchBox, useRefreshOnDownload, useRemembered } from '../../components/media'
import { ShowCard } from './ShowCard'

interface Found {
  query: string
  results: ShowHit[]
}

export function TvShows() {
  return (
    <GrabScope>
      <TvPage />
    </GrabScope>
  )
}

function TvPage() {
  const { t } = useTranslation('tv')
  const nav = useNav()
  const [found, setFound] = useRemembered<Found | null>('tv.search', null)
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; text: string; query: string }>({ kind: 'idle' })
  const latest = useRef(0)

  const search = useCallback(
    async (query: string, quiet = false) => {
      const mine = ++latest.current
      if (!quiet) setState({ kind: 'loading' })
      try {
        const results = await call('tv.search', { query })
        if (mine !== latest.current) return
        setFound({ query, results })
        setState({ kind: 'idle' })
      } catch (e) {
        if (mine !== latest.current) return
        // A quiet refresh that fails leaves the results already on screen alone.
        if (!quiet) setState({ kind: 'failed', text: errorText(t, e), query })
      }
    },
    [setFound, t]
  )

  // Coming back to the results (or a download finishing): refresh so Downloaded marks are current.
  const query = found?.query
  const refresh = () => {
    if (query) void search(query, true)
  }
  useEffect(refresh, []) // eslint-disable-line react-hooks/exhaustive-deps
  useRefreshOnDownload(refresh)

  const open = (show: ShowHit) => nav.go('show', { tmdbId: show.tmdbId, from: 'tv' })
  const recommended = useCallback(() => call('tv.recommended'), [])
  // Clearing the box goes back to the picks shown before any search.
  const typed = (text: string) => {
    if (text.trim() !== '') return
    latest.current++
    setFound(null)
    setState({ kind: 'idle' })
  }

  return (
    <div className="pad">
      <header className="ph">
        <div>
          <h1 className="title">{t('title')}</h1>
          <p>{t('sub')}</p>
        </div>
      </header>
      <SearchBox id="q-tv" kind="tv" label={t('searchLabel')} initial={found?.query ?? ''} onType={typed} onSearch={(q) => void search(q)} />
      {state.kind === 'loading' ? (
        <p className="empty" role="status">
          {t('loading')}
        </p>
      ) : state.kind === 'failed' ? (
        <div className="stat" role="alert">
          <p>{state.text}</p>
          <button className="btn" onClick={() => void search(state.query)}>
            {t('retry')}
          </button>
        </div>
      ) : found && found.results.length === 0 ? (
        <p className="empty">{t('empty', { query: found.query })}</p>
      ) : found ? (
        <div className="grid">
          {found.results.map((show) => (
            <ShowCard key={show.tmdbId} show={show} onOpen={open} />
          ))}
        </div>
      ) : (
        <RecommendedGrid ns="tv" load={recommended} card={(show) => <ShowCard key={show.tmdbId} show={show} onOpen={open} />} />
      )}
    </div>
  )
}
