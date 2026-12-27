import { Fragment, useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { BookDetails, BookVolume, GrabTarget } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { ActionButtons, BackButton, errorText, GrabScope, MarkBadge, Poster, useGrab, useRefreshOnDownload } from '../../components/media'
import { GrabButtons } from '../../components/media/GrabButtons'
import { Editions } from './Editions'
import { SeriesLine } from './SeriesLine'

export function Book() {
  return (
    <GrabScope>
      <BookPage />
    </GrabScope>
  )
}

function BookPage() {
  const { t } = useTranslation('books')
  const nav = useNav()
  const grab = useGrab()
  const { bookId, from } = nav.place.params
  const [book, setBook] = useState<BookDetails | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const latest = useRef(0)

  const load = useCallback(
    async (quiet = false) => {
      const mine = ++latest.current
      if (!quiet) {
        setBook(null)
        setFailed(null)
      }
      try {
        const details = await call('books.details', { bookId: String(bookId) })
        if (mine === latest.current) setBook(details)
      } catch (e) {
        if (mine === latest.current && !quiet) setFailed(errorText(t, e))
      }
    },
    [bookId, t]
  )
  useEffect(() => {
    void load()
  }, [load])
  useRefreshOnDownload(() => void load(true))

  const back = <BackButton place={String(from ?? 'books')} />

  if (failed) {
    return (
      <div className="pad">
        {back}
        <div className="stat" role="alert">
          <p>{failed}</p>
          <button className="btn" onClick={() => void load()}>
            {t('retry')}
          </button>
        </div>
      </div>
    )
  }
  if (!book) {
    return (
      <div className="pad">
        {back}
        <p className="empty" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }

  const volumes = book.volumes ?? []
  const series: GrabTarget = { kind: 'bookSeries', bookId: book.id }
  const facts: [string, string][] = [
    [t('authors', { count: book.authors.length }), book.authors.join(', ')],
    [t('year'), book.year ? String(book.year) : ''],
    [t('otherTitles'), book.otherTitles.join(', ')]
  ]

  return (
    <div className="pad">
      {back}
      <div className="hero">
        <Poster src={book.coverUrl} width={200} height={300} alt={book.title} />
        <div className="info">
          <h1 className="title">{book.title}</h1>
          <SeriesLine place={book.place} />
          <div className="meta">
            {book.kind === 'book' ? null : <span className="chip kind">{t(`kind.${book.kind}`)}</span>}
            {volumes.length > 0 ? <span className="mute">{t('volumeCount', { count: volumes.length })}</span> : null}
            <MarkBadge mark={book.mark} />
          </div>
          <div className="btns">
            {volumes.length > 0 ? (
              <GrabButtons
                target={series}
                withIcon
                autoLabel={t('wholeSeries')}
                autoTip={t('wholeSeriesTip')}
                onAuto={() => void grab.auto(series)}
                onInteractive={() => grab.interactive(series, { title: book.title })}
              />
            ) : (
              <ActionButtons listen={book.kind === 'book'} book={book} target={{ kind: 'book', bookId: book.id }} title={book.title} />
            )}
          </div>
          <dl className="facts">
            {facts
              .filter(([, value]) => value)
              .map(([label, value]) => (
                <Fragment key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </Fragment>
              ))}
          </dl>
        </div>
      </div>
      {book.description ? (
        <>
          <h2 className="sec">{t('story')}</h2>
          <p className="ov-full">{book.description}</p>
        </>
      ) : null}
      {volumes.length > 0 ? (
        <>
          <h2 className="sec">{t('volumes')}</h2>
          <div className="list">
            {volumes.map((volume) => (
              <VolumeRow key={volume.number} book={book} volume={volume} />
            ))}
          </div>
        </>
      ) : null}
      {book.volumes === null ? <Editions key={book.id} bookId={book.id} coverUrl={book.coverUrl} /> : null}
    </div>
  )
}

function VolumeRow({ book, volume }: { book: BookDetails; volume: BookVolume }) {
  const { t } = useTranslation('books')
  const name = t('volume', { number: volume.number })
  return (
    <div className="ep">
      <span className="cur" />
      <span className="n">{String(volume.number).padStart(2, '0')}</span>
      {volume.coverUrl ? <Poster src={volume.coverUrl} width={40} height={60} whenSeen /> : null}
      <div className="grow">
        <div className="nm">{volume.title ?? name}</div>
      </div>
      <MarkBadge mark={volume.mark} />
      <div className="btns">
        <ActionButtons
          small
          target={{ kind: 'bookVolume', bookId: book.id, volume: volume.number }}
          title={`${book.title} — ${name}`}
          book={{ title: `${book.title} — ${name}`, authors: book.authors, coverUrl: volume.coverUrl ?? book.coverUrl }}
        />
      </div>
    </div>
  )
}
