// Song, album and artist entries as they appear in search results and on the artist page.
import { useTranslation } from 'react-i18next'
import type { AlbumRow, ArtistRow, GrabTarget, SongRow } from '@shared/types'
import { useNav, type Screen } from '../../app/nav'
import { formatCount, formatLength, joinParts } from './format'
import type { Grab } from './grab'
import { GrabButtons } from '../../components/media/GrabButtons'
import { Cover, Cursor, KindChip, MarkBadge } from './parts'

export function Plays({ listens }: { listens: number }) {
  const { t, i18n } = useTranslation('music')
  const amount = formatCount(listens, i18n.language)
  return amount ? <span className="plays">{t('plays', { amount })}</span> : null
}

export function AutoInteractive({ target, title, grab }: { target: GrabTarget; title: string; grab: Grab }) {
  return (
    <div className="acts">
      <GrabButtons small iconOnly={false} target={target} onAuto={() => grab.auto(target)} onInteractive={() => grab.interactive(target, title)} />
    </div>
  )
}

interface RowProps {
  from: Screen
  grab: Grab
}

export function SongListRow({ song, from, grab, showArtist }: RowProps & { song: SongRow; showArtist?: boolean }) {
  const nav = useNav()
  const open = () => nav.go('song', { id: song.id, from })
  const length = formatLength(song.lengthMs)
  return (
    <div className="row">
      <Cursor />
      <button className="pic" tabIndex={-1} aria-hidden="true" onClick={open}>
        <Cover src={song.coverUrl} size={48} />
      </button>
      <div className="grow">
        <div className="nm">
          <button onClick={open}>{song.title}</button>
          <KindChip kind={song.kind} />
        </div>
        <div className="sub">{joinParts([showArtist && song.artist, song.album, song.year, length])}</div>
      </div>
      <MarkBadge mark={song.mark} />
      <Plays listens={song.listens} />
      <AutoInteractive target={{ kind: 'song', recordingId: song.id, albumId: song.albumId }} title={song.title} grab={grab} />
    </div>
  )
}

export function AlbumListRow({ album, from, grab }: RowProps & { album: AlbumRow }) {
  const nav = useNav()
  const open = () => nav.go('album', { id: album.id, from })
  return (
    <div className="row">
      <Cursor />
      <button className="pic" tabIndex={-1} aria-hidden="true" onClick={open}>
        <Cover src={album.coverUrl} size={48} />
      </button>
      <div className="grow">
        <div className="nm">
          <button onClick={open}>{album.title}</button>
          <KindChip kind={album.kind} />
        </div>
        <div className="sub">{joinParts([album.artist, album.year, album.type])}</div>
      </div>
      <MarkBadge mark={album.mark} />
      <Plays listens={album.listens} />
      <AutoInteractive target={{ kind: 'album', albumId: album.id }} title={album.title} grab={grab} />
    </div>
  )
}

export function ArtistListRow({ artist, from }: { artist: ArtistRow; from: Screen }) {
  const { t } = useTranslation('music')
  const nav = useNav()
  const open = () => nav.go('artist', { id: artist.id, from })
  return (
    // The whole row opens the artist (the name, the picture or empty space); the buttons' clicks bubble up to it.
    <div className="row" style={{ cursor: 'pointer' }} onClick={open}>
      <Cursor />
      <button className="pic" tabIndex={-1} aria-hidden="true">
        <Cover src={artist.pictureUrl} size={48} />
      </button>
      <div className="grow">
        <div className="nm">
          <button>{artist.name}</button>
        </div>
        <div className="sub">{artist.about}</div>
      </div>
      <MarkBadge mark={artist.mark} />
      <Plays listens={artist.listens} />
      <div className="acts">
        <button className="btn sm">
          {t('open')}
        </button>
      </div>
    </div>
  )
}
