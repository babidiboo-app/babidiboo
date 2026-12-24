import { useTranslation } from 'react-i18next'
import type { ShowHit } from '@shared/types'
import { ActionButtons, HitPoster, MarkBadge, Rating } from '../../components/media'

interface Props {
  show: ShowHit
  onOpen(show: ShowHit): void
}

/** A show in the results: poster, title, year, seasons, network, mark and the two actions. Never seasons or episodes. */
export function ShowCard({ show, onOpen }: Props) {
  const { t } = useTranslation('tv')
  return (
    <article className="card movie">
      <span className="cur" />
      <button className="pic" aria-label={t('open', { title: show.title })} onClick={() => onOpen(show)}>
        <HitPoster kind="show" hit={show} width={84} height={126} />
      </button>
      <div className="mi2">
        <h3>
          <button className="tl" onClick={() => onOpen(show)}>
            {show.title}
            {show.year ? <span className="yr"> ({show.year})</span> : null}
          </button>
        </h3>
        <div className="meta">
          {/* 0 = not known: a card built from a genre's or a person's list has no season count. */}
          {show.seasonCount > 0 ? <span>{t('seasons', { count: show.seasonCount })}</span> : null}
          {show.network ? <span>{show.network}</span> : null}
          <Rating value={show.rating} none={t('notRated')} />
          <MarkBadge mark={show.mark} />
        </div>
        <p className="ov one">{show.status}</p>
        <div className="btns">
          <ActionButtons small target={{ kind: 'show', tmdbId: show.tmdbId }} title={show.title} />
        </div>
      </div>
    </article>
  )
}
