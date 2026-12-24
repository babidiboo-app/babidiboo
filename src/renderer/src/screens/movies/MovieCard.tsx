import { useTranslation } from 'react-i18next'
import type { MovieHit } from '@shared/types'
import { ActionButtons, HitPoster, MarkBadge, Rating } from '../../components/media'

interface Props {
  movie: MovieHit
  onOpen(movie: MovieHit): void
}

/** One movie as a card: poster, title, year, mark and the two actions. Used by results and by "Also in the …". */
export function MovieCard({ movie, onOpen }: Props) {
  const { t } = useTranslation('movies')
  return (
    <article className="card movie">
      <span className="cur" />
      <button className="pic" aria-label={t('open', { title: movie.title })} onClick={() => onOpen(movie)}>
        <HitPoster kind="movie" hit={movie} width={84} height={126} />
      </button>
      <div className="mi2">
        <h3>
          <button className="tl" onClick={() => onOpen(movie)}>
            {movie.title}
            {movie.year ? <span className="yr"> ({movie.year})</span> : null}
          </button>
        </h3>
        <div className="meta">
          <Rating value={movie.rating} none={t('notRated')} />
          <MarkBadge mark={movie.mark} notOut={movie.notOut} />
        </div>
        <p className="ov one">{movie.tagline || movie.genres.join(', ')}</p>
        <div className="btns">
          <ActionButtons small target={{ kind: 'movie', tmdbId: movie.tmdbId }} title={movie.title} disabled={movie.notOut} />
        </div>
      </div>
    </article>
  )
}
