import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BookHit } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { errorText, GrabScope, SearchBox, useRefreshOnDownload, useRemembered } from '../../components/media'
import { BookCard } from './BookCard'

interface Found {
  query: string
  results: BookHit[]
  /** Set while a catalog's answer is missing: still being asked for, or given up on. */
  missing: 'asking' | 'gaveUp' | null
}

/** Times a search is asked again by itself for the catalog that did not answer. */
const ASK_AGAIN = 2

export function Books() {
  return (
    <GrabScope>
      <BooksPage />
    </GrabScope>
  )
}

function BooksPage() {
  const { t } = useTranslation('books')
  const nav = useNav()
  const [found, setFound] = useRemembered<Found | null>('books.search', null)
  const [state, setState] = useState<{ kind: 'idle' } | { kind: 'loading' } | { kind: 'failed'; text: string; query: string }>({ kind: 'idle' })
  const latest = useRef(0)

  const search = useCallback(
    async (query: string, quiet = false) => {
      const mine = ++latest.current
      if (!quiet) setState({ kind: 'loading' })
      let shown: Found | null = null
      try {
        for (let again = 0; again <= ASK_AGAIN; again++) {
          const { hits, complete } = await call('books.search', { query })
          if (mine !== latest.current) return
          shown = { query, results: hits, missing: complete ? null : again < ASK_AGAIN ? 'asking' : 'gaveUp' }
          setFound(shown)
          setState({ kind: 'idle' })
          if (complete) return
        }
      } catch (e) {
        if (mine !== latest.current) return
        // A later ask that fails leaves the results already on screen alone.
        if (shown) setFound({ ...shown, missing: 'gaveUp' })
        else if (!quiet) setState({ kind: 'failed', text: errorText(t, e), query })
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

  const open = (book: BookHit) => nav.go('book', { bookId: book.id, from: 'books' })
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
      <SearchBox id="q-books" kind="books" label={t('searchLabel')} initial={found?.query ?? ''} onType={typed} onSearch={(q) => void search(q)} />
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
      ) : found ? (
        <>
          {found.missing === 'asking' ? (
            <p className="note tip" role="status">
              {t('stillLooking')}
            </p>
          ) : found.missing === 'gaveUp' ? (
            <div className="note" role="alert">
              <p>{t('incomplete')}</p>
              <button className="btn" onClick={() => void search(found.query)}>
                {t('retry')}
              </button>
            </div>
          ) : found.results.length === 0 ? (
            <p className="empty">{t('empty', { query: found.query })}</p>
          ) : null}
          <div className="grid">
            {found.results.map((book) => (
              <BookCard key={book.id} book={book} onOpen={open} />
            ))}
          </div>
        </>
      ) : (
        <p className="empty">{t('start')}</p>
      )}
    </div>
  )
}
