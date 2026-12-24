import { useTranslation } from 'react-i18next'
import type { MovieHit, ShowHit } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { BackButton, GrabScope, Poster } from '../../components/media'
import { MovieCard } from '../movies/MovieCard'
import { ShowCard } from '../tv/ShowCard'
import type { RoleKind } from './links'
import { ListingStatus } from './ListingStatus'
import { useListing } from './useListing'

/** Everything one actor, director or creator is in, opened from a name on a movie or show page. */
export function PersonScreen() {
  return (
    <GrabScope>
      <PersonPage />
    </GrabScope>
  )
}

function PersonPage() {
  const { t } = useTranslation('browse')
  const nav = useNav()
  const { personId, name, photo, role, roleKind, from, fromTitle } = nav.place.params
  const who = String(name ?? '')
  const { state, reload } = useListing(() => call('people.credits', { personId: Number(personId) }))

  const title = String(fromTitle ?? '')
  const kind = roleKind as RoleKind
  const line =
    kind === 'director'
      ? t('directed', { title })
      : kind === 'creator'
        ? t('created', { title })
        : role
          ? t('plays', { role: String(role), title })
          : t('appearsIn', { title })
  const openMovie = (movie: MovieHit) => nav.go('movie', { tmdbId: movie.tmdbId, from: 'person', fromTitle: who })
  const openShow = (show: ShowHit) => nav.go('show', { tmdbId: show.tmdbId, from: 'person', fromTitle: who })

  return (
    <div className="pad">
      <BackButton place={String(from ?? 'movie')} name={title} />
      <div className="hero">
        <Poster src={photo ? String(photo) : null} width={120} height={180} alt={who} />
        <div className="info">
          <h1 className="title">{who}</h1>
          <div className="mute">{line}</div>
          <p>{t('personSub')}</p>
        </div>
      </div>
      {state.kind !== 'ready' ? (
        <ListingStatus state={state} onRetry={reload} />
      ) : state.value.movies.length === 0 && state.value.shows.length === 0 ? (
        <p className="empty">{t('personEmpty', { name: who })}</p>
      ) : (
        <>
          {state.value.movies.length > 0 ? (
            <>
              <h2 className="sec">{t('movies')}</h2>
              <div className="grid">
                {state.value.movies.map((movie) => (
                  <MovieCard key={movie.tmdbId} movie={movie} onOpen={openMovie} />
                ))}
              </div>
            </>
          ) : null}
          {state.value.shows.length > 0 ? (
            <>
              <h2 className="sec">{t('shows')}</h2>
              <div className="grid">
                {state.value.shows.map((show) => (
                  <ShowCard key={show.tmdbId} show={show} onOpen={openShow} />
                ))}
              </div>
            </>
          ) : null}
        </>
      )}
    </div>
  )
}
