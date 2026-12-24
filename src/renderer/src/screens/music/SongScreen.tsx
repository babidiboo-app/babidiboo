// Song page: the strip of albums it is on (browse only), and Download / Interactive. A song on
// several albums asks which one it should come from; one click on a cover picks it and starts (SPEC L355).
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SongAlbumChoice, SongView } from '@shared/types'
import { useNav } from '../../app/nav'
import { call, on } from '../../lib/babi'
import { GrabButtons } from '../../components/media/GrabButtons'
import { joinParts, formatCount, formatLength } from './format'
import { useGrab } from './grab'
import { BackLink, Cover, Cursor, ErrorNote, KindChip, MarkBadge, Modal, Waiting, useLoad } from './parts'

type Way = 'auto' | 'interactive'

function AlbumFacts({ album }: { album: SongAlbumChoice }) {
  const { t } = useTranslation('music')
  return (
    <span className="sub mute">{joinParts([album.type, album.year, album.original && t('song.original')])}</span>
  )
}

export function SongScreen() {
  const { t, i18n } = useTranslation('music')
  const nav = useNav()
  const id = String(nav.place.params.id ?? '')
  const grab = useGrab('song')
  const { data: whole, error, loading, reload } = useLoad(() => call('music.song', { id }), id)
  // The page as soon as the recording is known; the other albums it is on and its plays follow.
  const [early, setEarly] = useState<SongView | null>(null)
  useEffect(() => {
    setEarly(null)
    return on('music.songProgress', (event) => {
      if (event.id === id) setEarly(event.song)
    })
  }, [id])
  const song = whole ?? (loading && early?.id === id ? early : null)
  const [picking, setPicking] = useState<Way | null>(null)

  if (error) {
    return (
      <div className="pad">
        <BackLink />
        <ErrorNote error={error} onRetry={reload} />
      </div>
    )
  }
  if (!song) {
    return (
      <div className="pad">
        <BackLink />
        <Waiting text={t('loading')} />
      </div>
    )
  }

  const go = (way: Way, albumId: string) => {
    const target = { kind: 'song', recordingId: song.id, albumId } as const
    if (way === 'auto') grab.auto(target)
    else grab.interactive(target, song.title)
  }
  const start = (way: Way) => {
    if (song.albums.length === 1) go(way, song.albums[0]!.id)
    else setPicking(way)
  }
  const plays = formatCount(song.listens, i18n.language)
  const facts = joinParts([
    formatLength(song.lengthMs),
    song.firstReleased && t('song.firstReleased', { date: song.firstReleased }),
    plays && t('plays', { amount: plays })
  ])

  return (
    <div className="pad">
      <BackLink />
      <div className="hero">
        <Cover src={song.coverUrl} size={150} alt={song.title} />
        <div className="info">
          <h1 className="title">
            {song.title} <KindChip kind={song.kind} />
          </h1>
          <div>
            <button className="link" onClick={() => nav.go('artist', { id: song.artistId, from: 'song' })}>
              {song.artist}
            </button>
          </div>
          {facts ? <div className="mute">{facts}</div> : null}
          <div className="btns markrow">
            <MarkBadge mark={song.mark} />
          </div>
          <div className="btns">
            <GrabButtons
              target={{ kind: 'song', recordingId: song.id, albumId: song.albums[0]?.id ?? '' }}
              autoLabel={t('song.download')}
              disabled={!whole || !song.albums.length}
              onAuto={() => start('auto')}
              onInteractive={() => start('interactive')}
            />
          </div>
        </div>
      </div>
      {grab.ui}
      <h2 className="sec" style={{ marginTop: 28 }}>
        {t('song.onAlbums')}
      </h2>
      {!whole ? <Waiting text={t('song.moreAlbums')} /> : null}
      {song.albums.length ? (
        <>
          <p className="mute" style={{ marginBottom: 12 }}>
            {t('song.onAlbumsHint')}
          </p>
          <div className="strip">
            {song.albums.map((album) => (
              <div className="tile" key={album.id}>
                <Cursor />
                <button
                  className="pic"
                  aria-label={t('song.openAlbum', { title: album.title })}
                  onClick={() => nav.go('album', { id: album.id, from: 'song' })}
                >
                  <Cover src={album.coverUrl} size={144} />
                </button>
                <button className="nm" onClick={() => nav.go('album', { id: album.id, from: 'song' })}>
                  {album.title}
                </button>
                <AlbumFacts album={album} />
                {album.downloaded ? <MarkBadge mark="downloaded" /> : null}
              </div>
            ))}
          </div>
        </>
      ) : whole ? (
        <p className="empty">{t('song.noAlbums')}</p>
      ) : null}
      {picking ? (
        <Modal title={t('song.pickTitle', { title: song.title })} onClose={() => setPicking(null)}>
          <p className="mute">{t('song.pickText')}</p>
          <div className="mgrid">
            {song.albums.map((album, i) => (
              <button
                key={album.id}
                className="tile pk"
                data-first={i === 0 ? '' : undefined}
                onClick={() => {
                  setPicking(null)
                  go(picking, album.id)
                }}
              >
                <Cursor />
                <Cover src={album.coverUrl} size={144} />
                <span className="nm">{album.title}</span>
                <AlbumFacts album={album} />
                {album.downloaded ? <MarkBadge mark="downloaded" /> : null}
              </button>
            ))}
          </div>
        </Modal>
      ) : null}
    </div>
  )
}
