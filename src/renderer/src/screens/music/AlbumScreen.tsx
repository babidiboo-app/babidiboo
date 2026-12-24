// Album page: Download album (or Interactive) and a Download button per song, in album order.
import { useTranslation } from 'react-i18next'
import { useNav } from '../../app/nav'
import { call } from '../../lib/babi'
import { GrabButtons } from '../../components/media/GrabButtons'
import { formatCount, formatLength, joinParts, trackNumber } from './format'
import { useGrab } from './grab'
import { AlbumsLikeThis } from './LikeThis'
import { BackLink, Cover, Cursor, ErrorNote, KindChip, MarkBadge, Waiting, useLoad } from './parts'
import { Plays } from './rows'

export function AlbumScreen() {
  const { t, i18n } = useTranslation('music')
  const nav = useNav()
  const id = String(nav.place.params.id ?? '')
  const grab = useGrab('album')
  const { data: album, error, loading, reload } = useLoad(() => call('music.album', { id }), id)

  if (error) {
    return (
      <div className="pad">
        <BackLink />
        <ErrorNote error={error} onRetry={reload} />
      </div>
    )
  }
  if (loading || !album) {
    return (
      <div className="pad">
        <BackLink />
        <Waiting text={t('loading')} />
      </div>
    )
  }

  const plays = formatCount(album.listens, i18n.language)
  const albumTarget = { kind: 'album', albumId: album.id } as const
  return (
    <div className="pad">
      <BackLink />
      <div className="hero">
        <Cover src={album.coverUrl} size={170} alt={album.title} />
        <div className="info">
          <h1 className="title">
            {album.title} <KindChip kind={album.kind} />
          </h1>
          <div>
            <button className="link" onClick={() => nav.go('artist', { id: album.artistId, from: 'album' })}>
              {album.artist}
            </button>
            {` · ${joinParts([album.type, album.year])}`}
          </div>
          {plays ? <div className="mute">{t('plays', { amount: plays })}</div> : null}
          <div className="btns markrow">
            <MarkBadge mark={album.mark} />
          </div>
          <div className="btns">
            <GrabButtons
              target={albumTarget}
              autoLabel={t('album.download')}
              onAuto={() => grab.auto(albumTarget)}
              onInteractive={() => grab.interactive(albumTarget, album.title)}
            />
          </div>
        </div>
      </div>
      {grab.ui}
      <h2 className="sec" style={{ marginTop: 28 }}>
        {t('album.songs')}
      </h2>
      {album.tracks.length ? (
        <div className="list">
          {album.tracks.map((track) => {
            const length = formatLength(track.lengthMs)
            return (
              <div className="trk" key={`${track.disc}-${track.position}-${track.recordingId}`}>
                <Cursor />
                <span className="no">{trackNumber(track.number)}</span>
                <span className="grow">
                  <button
                    style={{ textDecoration: 'underline', textDecorationColor: 'var(--line)', textDecorationThickness: 2, textUnderlineOffset: 4 }}
                    onClick={() => nav.go('song', { id: track.recordingId, from: 'album' })}
                  >
                    {track.title}
                  </button>
                </span>
                {length ? <span className="mute">{length}</span> : null}
                <Plays listens={track.listens} />
                <MarkBadge mark={track.mark} />
                <GrabButtons
                  small
                  interactive={false}
                  iconSize={14}
                  autoTip={t('album.downloadSong')}
                  autoName={t('album.downloadSongNamed', { title: track.title })}
                  target={{ kind: 'song', recordingId: track.recordingId, albumId: album.id }}
                  onAuto={() => grab.auto({ kind: 'song', recordingId: track.recordingId, albumId: album.id })}
                  onInteractive={() => undefined}
                />
              </div>
            )
          })}
        </div>
      ) : (
        <p className="empty">{t('album.noSongs')}</p>
      )}
      {album.artistId ? <AlbumsLikeThis key={album.id} artistId={album.artistId} albumId={album.id} grab={grab} /> : null}
    </div>
  )
}
