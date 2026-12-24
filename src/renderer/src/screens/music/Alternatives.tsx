// "Albums with these songs I can download": shown once Auto found no whole copy of an album. Main lists the
// artist's other albums holding most of its songs that it confirmed it can get (a torrent, or every song on
// YouTube Music), filling in as each is confirmed.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AlbumAlternative, AlbumAlternatives as Found, GrabTarget } from '@shared/types'
import { useNav, type Screen } from '../../app/nav'
import { call, on } from '../../lib/babi'
import { GrabButtons } from '../../components/media/GrabButtons'
import { Cover, Cursor, KindChip, Waiting } from './parts'

/** Songs listed before "and N more". */
const SONGS_SHOWN = 5

interface Props {
  albumId: string
  /** The screen the album links come back to. */
  from: Screen
  auto(target: GrabTarget): void
  interactive(target: GrabTarget, title: string): void
}

export function AlbumAlternatives({ albumId, from, auto, interactive }: Props) {
  const { t } = useTranslation('music')
  const [shown, setShown] = useState<Found | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    let finished = false
    setShown(null)
    setFailed(false)
    const off = on('grab.albumAlternativesProgress', (partial) => {
      if (live && !finished && partial.albumId === albumId) setShown(partial)
    })
    call('grab.albumAlternatives', { albumId }).then(
      (full) => {
        if (!live) return
        finished = true
        setShown(full)
      },
      () => live && setFailed(true)
    )
    return () => {
      live = false
      off()
    }
  }, [albumId])

  const albums = shown?.albums ?? []
  const done = failed || shown?.complete === true
  const unreachable = failed || shown?.reason === 'unreachable'
  return (
    <section aria-labelledby="album-alternatives">
      <h2 className="sec" id="album-alternatives" style={{ marginTop: 20 }}>
        {t('album.alternatives.title')}
      </h2>
      {!done ? <Waiting className="hintline" text={t('album.alternatives.loading')} /> : null}
      {done && albums.length === 0 ? <p className="hintline">{t(unreachable ? 'album.alternatives.unreachable' : 'album.alternatives.none')}</p> : null}
      {albums.length > 0 ? (
        <div className="list">
          {albums.map((album) => (
            <AlternativeRow key={album.albumId} album={album} from={from} auto={auto} interactive={interactive} />
          ))}
        </div>
      ) : null}
    </section>
  )
}

function AlternativeRow({ album, from, auto, interactive }: Omit<Props, 'albumId'> & { album: AlbumAlternative }) {
  const { t } = useTranslation('music')
  const nav = useNav()
  const [allSongs, setAllSongs] = useState(false)
  const open = () => nav.go('album', { id: album.albumId, from })
  const target: GrabTarget = { kind: 'album', albumId: album.albumId }
  const more = album.shared.length - SONGS_SHOWN
  const songs = allSongs || more <= 0 ? album.shared : album.shared.slice(0, SONGS_SHOWN)
  const source = t(`album.alternatives.source.${album.source}`)
  return (
    <div className="row">
      <Cursor />
      <button className="pic" tabIndex={-1} aria-hidden="true" onClick={open}>
        <Cover src={album.coverUrl} size={48} />
      </button>
      <div className="grow">
        <div className="nm">
          <button onClick={open} title={t('album.alternatives.open')}>
            {album.year ? `${album.title} (${album.year})` : album.title}
          </button>
          <KindChip kind={album.kind} />
        </div>
        <div className="sub">{t('album.alternatives.count', { shared: album.sharedCount, total: album.wantedCount, source })}</div>
        <div className="sub mute">
          {songs.join(', ')}
          {!allSongs && more > 0 ? (
            <>
              {' '}
              <button type="button" className="link" onClick={() => setAllSongs(true)}>
                {t('album.alternatives.more', { count: more })}
              </button>
            </>
          ) : null}
        </div>
      </div>
      <div className="acts">
        <GrabButtons small iconOnly={false} target={target} autoLabel={t('album.alternatives.download')} onAuto={() => auto(target)} onInteractive={() => interactive(target, album.title)} />
      </div>
    </div>
  )
}
