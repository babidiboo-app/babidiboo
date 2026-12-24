import { useTranslation } from 'react-i18next'
import type { MovieHit, ShowHit } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { BackButton, GrabScope } from '../../components/media'
import { MovieCard } from '../movies/MovieCard'
import { ShowCard } from '../tv/ShowCard'
import { ListingStatus } from './ListingStatus'
import { useListing } from './useListing'

/** The most popular movies or shows of one genre, opened from a genre on a movie or show page. */
export function GenreScreen() {
  return (
    <GrabScope>
      <GenrePage />
    </GrabScope>
  )
}

type Titles = { kind: 'movie'; movies: MovieHit[] } | { kind: 'show'; shows: ShowHit[] }

function GenrePage() {
  const { t } = useTranslation('browse')
  const nav = useNav()
  const { genreId, name, kind, from, fromTitle } = nav.place.params
  const genre = String(name ?? '')
  const id = Number(genreId)
  const { state, reload } = useListing<Titles>(async () =>
    kind === 'show' ? { kind: 'show', shows: await call('tv.genre', { genreId: id }) } : { kind: 'movie', movies: await call('movies.genre', { genreId: id }) }
  )
  const openMovie = (movie: MovieHit) => nav.go('movie', { tmdbId: movie.tmdbId, from: 'genre', fromTitle: genre })
  const openShow = (show: ShowHit) => nav.go('show', { tmdbId: show.tmdbId, from: 'genre', fromTitle: genre })

  return (
    <div className="pad">
      <BackButton place={String(from ?? 'movie')} name={String(fromTitle ?? '')} />
      <header className="ph">
        <div>
          <h1 className="title">{genre}</h1>
          <p>{t(kind === 'show' ? 'showGenreSub' : 'movieGenreSub')}</p>
        </div>
      </header>
      {state.kind !== 'ready' ? (
        <ListingStatus state={state} onRetry={reload} />
      ) : (state.value.kind === 'movie' ? state.value.movies.length : state.value.shows.length) === 0 ? (
        <p className="empty">{t('genreEmpty')}</p>
      ) : (
        <div className="grid">
          {state.value.kind === 'movie'
            ? state.value.movies.map((movie) => <MovieCard key={movie.tmdbId} movie={movie} onOpen={openMovie} />)
            : state.value.shows.map((show) => <ShowCard key={show.tmdbId} show={show} onOpen={openShow} />)}
        </div>
      )}
    </div>
  )
}
