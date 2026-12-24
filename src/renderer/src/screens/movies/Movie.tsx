import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { MovieDetails, MovieHit } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import {
  ActionButtons,
  BackButton,
  CastList,
  errorText,
  formatDate,
  GrabScope,
  HitPoster,
  LikeThis,
  MarkBadge,
  NameLinks,
  Rating,
  useRefreshOnDownload
} from '../../components/media'
import { useBrowseLinks } from '../browse/links'
import { MovieCard } from './MovieCard'

export function Movie() {
  return (
    <GrabScope>
      <MoviePage />
    </GrabScope>
  )
}

function MoviePage() {
  const { t, i18n } = useTranslation('movies')
  const nav = useNav()
  const { tmdbId, from, fromTitle } = nav.place.params
  const [movie, setMovie] = useState<MovieDetails | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const latest = useRef(0)

  const load = useCallback(
    async (quiet = false) => {
      const mine = ++latest.current
      if (!quiet) {
        setMovie(null)
        setFailed(null)
      }
      try {
        const details = await call('movies.details', { tmdbId: Number(tmdbId) })
        if (mine === latest.current) setMovie(details)
      } catch (e) {
        if (mine === latest.current && !quiet) setFailed(errorText(t, e))
      }
    },
    [tmdbId, t]
  )
  useEffect(() => {
    void load()
  }, [load])
  useRefreshOnDownload(() => void load(true))

  const links = useBrowseLinks('movie', movie?.title ?? '')

  // Back names the page it returns to when that page has a name of its own (a movie, a person, a genre).
  const back = <BackButton place={String(from ?? 'movies')} {...(fromTitle ? { name: String(fromTitle) } : {})} />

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
  if (!movie) {
    return (
      <div className="pad">
        {back}
        <p className="empty" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }

  const open = (other: MovieHit) => nav.go('movie', { tmdbId: other.tmdbId, from: 'movie', fromTitle: movie.title })
  const language = i18n.language
  const facts: [string, ReactNode][] = [
    [movie.notOut ? t('comesOut') : t('released'), movie.releaseDate ? formatDate(movie.releaseDate, language) : ''],
    [t('runtime'), runtimeText(movie.runtimeMin, t)],
    [t('genres'), movie.genres.length > 0 ? <NameLinks items={movie.genres} tip={links.genreTip} onOpen={links.openGenre} /> : ''],
    [
      t('director'),
      movie.director.length > 0 ? <NameLinks items={movie.director} tip={links.personTip} onOpen={(p) => links.openPerson(p, 'director')} /> : ''
    ]
  ]

  return (
    <div className="pad">
      {back}
      <div className="hero">
        <HitPoster kind="movie" hit={movie} width={200} height={300} alt={movie.title} />
        <div className="info">
          <h1 className="title">{movie.title}</h1>
          <div className="mute">{movie.year}</div>
          {movie.tagline ? <p className="tagline">“{movie.tagline}”</p> : null}
          <div className="meta">
            <Rating value={movie.rating} suffix={t('outOf')} none={t('notRated')} />
            <MarkBadge mark={movie.mark} notOut={movie.notOut} />
          </div>
          <div className="btns">
            <ActionButtons target={{ kind: 'movie', tmdbId: movie.tmdbId }} title={movie.title} disabled={movie.notOut} />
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
      {movie.collection && movie.collection.parts.length > 0 ? (
        <>
          <h2 className="sec">{t('alsoIn', { name: movie.collection.name })}</h2>
          <div className="grid">
            {movie.collection.parts.map((part) => (
              <MovieCard key={part.tmdbId} movie={part} onOpen={open} />
            ))}
          </div>
        </>
      ) : null}
      {movie.overview ? (
        <>
          <h2 className="sec">{t('story')}</h2>
          <p className="ov-full">{movie.overview}</p>
        </>
      ) : null}
      {movie.cast.length > 0 ? (
        <>
          <h2 className="sec">{t('cast')}</h2>
          <CastList cast={movie.cast} tip={links.personTip} onOpen={(p) => links.openPerson(p, 'cast')} />
        </>
      ) : null}
      <LikeThis<MovieHit>
        key={movie.tmdbId}
        ns="movies"
        load={() => call('movies.like', { tmdbId: movie.tmdbId })}
        shown={[movie.tmdbId, ...(movie.collection?.parts ?? []).map((p) => p.tmdbId)]}
        card={(other) => <MovieCard key={other.tmdbId} movie={other} onOpen={open} />}
      />
    </div>
  )
}

function runtimeText(minutes: number | null, t: TFunction<'movies'>): string {
  if (!minutes || minutes <= 0) return ''
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return t('runtimeMinutes', { minutes: rest })
  return rest === 0 ? t('runtimeHours', { hours }) : t('runtimeHoursMinutes', { hours, minutes: rest })
}
