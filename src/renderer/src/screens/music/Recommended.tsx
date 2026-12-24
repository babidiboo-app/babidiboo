// The Music tab before any search: albums from artists like the ones downloaded last, or what
// people play this week when no song was downloaded yet (SPEC "Before any search").
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { MusicRecommended } from '@shared/types'
import { useRefreshOnDownload } from '../../components/media'
import { call, on } from '../../lib/babi'
import type { Grab } from './grab'
import { ErrorNote, Waiting, isCancelled } from './parts'
import { AlbumListRow, ArtistListRow } from './rows'

// The last picks outlive the screen so Back from an album lands on them at once.
let remembered: MusicRecommended | null = null

export function forgetRecommended(): void {
  remembered = null
}

export function Recommended({ grab }: { grab: Grab }) {
  const { t } = useTranslation('music')
  const [shown, setShown] = useState<MusicRecommended | null>(remembered)
  const [error, setError] = useState<unknown>(null)
  const [asking, setAsking] = useState(false)
  const latest = useRef(0)
  // True while this screen's own call runs, so only its progress shows.
  const live = useRef(false)

  const show = (picks: MusicRecommended) => {
    remembered = picks
    setShown(picks)
  }

  const load = async () => {
    const ticket = ++latest.current
    live.current = true
    setAsking(true)
    setError(null)
    try {
      const picks = await call('music.recommended')
      if (ticket === latest.current) show(picks)
    } catch (e) {
      // Dropped because another music page opened since: not a failure.
      if (ticket === latest.current && !isCancelled(e)) setError(e)
    } finally {
      if (ticket === latest.current) {
        live.current = false
        setAsking(false)
      }
    }
  }

  useEffect(() => {
    const off = on('music.recommendedProgress', (picks) => {
      if (live.current) show(picks)
    })
    void load()
    return () => {
      off()
      latest.current++
      live.current = false
    }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useRefreshOnDownload(() => void load())

  const forYou = shown?.basis === 'history'
  const waiting = asking && !shown?.complete
  return (
    <>
      {shown && (shown.albums.length > 0 || shown.artists.length > 0) ? (
        <h2 className="sec">{t(forYou ? 'recommend.forYou' : 'recommend.popular')}</h2>
      ) : null}
      {waiting ? <Waiting text={t('recommend.loading')} /> : null}
      {error && !shown ? <ErrorNote error={error} onRetry={() => void load()} /> : null}
      {shown && shown.albums.length > 0 ? (
        <section>
          <h3 className="subsec">{t(forYou ? 'recommend.albumsLike' : 'recommend.albumsPopular')}</h3>
          <div className="list">
            {shown.albums.map((album) => (
              <AlbumListRow key={album.id} album={album} from="music" grab={grab} />
            ))}
          </div>
        </section>
      ) : null}
      {shown && shown.artists.length > 0 ? (
        <section>
          <h3 className="subsec">{t(forYou ? 'recommend.artistsLike' : 'recommend.artistsPopular')}</h3>
          <div className="list">
            {shown.artists.map((artist) => (
              <ArtistListRow key={artist.id} artist={artist} from="music" />
            ))}
          </div>
        </section>
      ) : null}
    </>
  )
}
