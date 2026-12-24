import { Fragment, useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { Episode, Season, ShowDetails, ShowHit } from '@shared/types'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { PixelIcon } from '../../components/PixelIcon'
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
  Poster,
  Rating,
  useRefreshOnDownload
} from '../../components/media'
import { useBrowseLinks } from '../browse/links'
import { ShowCard } from './ShowCard'

export function Show() {
  return (
    <GrabScope>
      <ShowPage />
    </GrabScope>
  )
}

function ShowPage() {
  const { t } = useTranslation('tv')
  const nav = useNav()
  const { tmdbId, from, fromTitle } = nav.place.params
  const [show, setShow] = useState<ShowDetails | null>(null)
  const [failed, setFailed] = useState<string | null>(null)
  const [openSeason, setOpenSeason] = useState<number | null>(null)
  const latest = useRef(0)

  const load = useCallback(
    async (quiet = false) => {
      const mine = ++latest.current
      if (!quiet) {
        setShow(null)
        setFailed(null)
      }
      try {
        const details = await call('tv.details', { tmdbId: Number(tmdbId) })
        if (mine === latest.current) setShow(details)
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

  const links = useBrowseLinks('show', show?.title ?? '')
  const back = <BackButton place={String(from ?? 'tv')} {...(fromTitle ? { name: String(fromTitle) } : {})} />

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
  if (!show) {
    return (
      <div className="pad">
        {back}
        <p className="empty" role="status">
          {t('loading')}
        </p>
      </div>
    )
  }

  const nothingAired = show.seasons.every((s) => s.airedCount === 0)
  const facts: [string, ReactNode][] = [
    [t('network'), show.network],
    [
      t('createdBy'),
      show.createdBy.length > 0 ? <NameLinks items={show.createdBy} tip={links.personTip} onOpen={(p) => links.openPerson(p, 'creator')} /> : ''
    ],
    [t('genres'), show.genres.length > 0 ? <NameLinks items={show.genres} tip={links.genreTip} onOpen={links.openGenre} /> : '']
  ]
  const summary = [show.year, show.status, t('seasons', { count: show.seasonCount }), t('episodes', { count: show.episodeCount })]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="pad">
      {back}
      <div className="hero">
        <HitPoster kind="show" hit={show} width={170} height={255} alt={show.title} />
        <div className="info">
          <h1 className="title">{show.title}</h1>
          <div className="mute">{summary}</div>
          <div className="meta">
            <Rating value={show.rating} suffix={t('outOf')} none={t('notRated')} />
            <MarkBadge mark={show.mark} />
          </div>
          <div className="btns">
            <ActionButtons target={{ kind: 'show', tmdbId: show.tmdbId }} title={show.title} disabled={nothingAired} />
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
      {show.overview ? (
        <>
          <h2 className="sec">{t('story')}</h2>
          <p className="ov-full">{show.overview}</p>
        </>
      ) : null}
      {show.seasons.length > 0 ? (
        <>
          <h2 className="sec">{t('seasonsHeading')}</h2>
          <div className="list">
            {show.seasons.map((season) => (
              <SeasonRow
                key={season.number}
                show={show}
                season={season}
                open={openSeason === season.number}
                onToggle={() => setOpenSeason(openSeason === season.number ? null : season.number)}
              />
            ))}
          </div>
        </>
      ) : null}
      {show.cast.length > 0 ? (
        <>
          <h2 className="sec">{t('cast')}</h2>
          <CastList cast={show.cast} tip={links.personTip} onOpen={(p) => links.openPerson(p, 'cast')} />
        </>
      ) : null}
      <LikeThis<ShowHit>
        key={show.tmdbId}
        ns="tv"
        load={() => call('tv.like', { tmdbId: show.tmdbId })}
        shown={[show.tmdbId]}
        card={(other) => (
          <ShowCard key={other.tmdbId} show={other} onOpen={(hit) => nav.go('show', { tmdbId: hit.tmdbId, from: 'show', fromTitle: show.title })} />
        )}
      />
    </div>
  )
}

function SeasonRow({ show, season, open, onToggle }: { show: ShowDetails; season: Season; open: boolean; onToggle(): void }) {
  const { t } = useTranslation('tv')
  return (
    <div className={open ? 'season open' : 'season'}>
      <div className="sh">
        <span className="cur" />
        <button className="grow tgl" aria-expanded={open} onClick={onToggle} style={{ display: 'flex', gap: 10, alignItems: 'center' }}>
          <PixelIcon name="chev" size={9} />
          <span>
            <h3>{season.name}</h3>
            <span className="sub mute">{[season.year, t('episodes', { count: season.episodeCount })].filter(Boolean).join(' · ')}</span>
          </span>
        </button>
        <MarkBadge mark={season.mark} />
        <div className="btns">
          <ActionButtons
            small
            target={{ kind: 'season', tmdbId: show.tmdbId, season: season.number }}
            title={`${show.title} — ${season.name}`}
            disabled={season.airedCount === 0}
          />
        </div>
      </div>
      {open ? (
        <div className="eps">
          {season.episodes.map((episode) => (
            <EpisodeRow key={episode.number} show={show} season={season} episode={episode} />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function EpisodeRow({ show, season, episode }: { show: ShowDetails; season: Season; episode: Episode }) {
  const { t, i18n } = useTranslation('tv')
  const when = episode.airDate ? t(episode.aired ? 'aired' : 'comesOut', { date: formatDate(episode.airDate, i18n.language) }) : ''
  return (
    <div className="ep">
      <span className="cur" />
      <span className="n">{String(episode.number).padStart(2, '0')}</span>
      <Poster src={episode.stillUrl} width={80} height={45} alt={episode.title} />
      <div className="grow">
        <div className="nm">{episode.title}</div>
        {when ? (
          <div className="sub mute" style={{ fontSize: 14 }}>
            {when}
          </div>
        ) : null}
      </div>
      <MarkBadge mark={episode.mark} />
      <div className="btns">
        <ActionButtons
          small
          target={{ kind: 'episode', tmdbId: show.tmdbId, season: season.number, episode: episode.number }}
          title={`${show.title} — ${season.name}, ${episode.title}`}
          disabled={!episode.aired}
        />
      </div>
    </div>
  )
}
