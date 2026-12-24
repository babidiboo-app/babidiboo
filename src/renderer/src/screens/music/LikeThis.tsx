// The "like this" sections of the artist and album pages (SPEC "Music — what the user sees"). Each is
// asked for once its page is on screen and says nothing when empty or out of reach: the page is whole without it.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { AlbumsLike, ArtistRow } from '@shared/types'
import { call, on } from '../../lib/babi'
import type { Grab } from './grab'
import { Waiting } from './parts'
import { AlbumListRow, ArtistListRow } from './rows'

/** An artist page's "Similar artists" (ListenBrainz's, best first). */
export function SimilarArtists({ artistId }: { artistId: string }) {
  const { t } = useTranslation('music')
  const [artists, setArtists] = useState<ArtistRow[] | null>(null)
  useEffect(() => {
    let live = true
    setArtists(null)
    call('music.similarArtists', { id: artistId }).then(
      (found) => live && setArtists(found),
      () => live && setArtists([])
    )
    return () => {
      live = false
    }
  }, [artistId])
  if (!artists || artists.length === 0) return null
  return (
    <section aria-labelledby="artist-similar">
      <h2 className="sec" id="artist-similar" style={{ marginTop: 28 }}>
        {t('artist.similar')}
      </h2>
      <div className="list">
        {artists.map((artist) => (
          <ArtistListRow key={artist.id} artist={artist} from="artist" />
        ))}
      </div>
    </section>
  )
}

/** An album page's "Albums from artists like this one", filling in as each artist's albums arrive. */
export function AlbumsLikeThis({ artistId, albumId, grab }: { artistId: string; albumId: string; grab: Grab }) {
  const { t } = useTranslation('music')
  const [shown, setShown] = useState<AlbumsLike | null>(null)
  const [failed, setFailed] = useState(false)
  useEffect(() => {
    let live = true
    let finished = false
    setShown(null)
    setFailed(false)
    const off = on('music.albumsLikeProgress', (partial) => {
      if (live && !finished && partial.artistId === artistId) setShown(partial)
    })
    call('music.albumsLike', { artistId }).then(
      (full) => {
        if (!live) return
        finished = true
        setShown(full)
      },
      // Dropped for a newer page, or out of reach: either way the section keeps quiet.
      () => live && setFailed(true)
    )
    return () => {
      live = false
      off()
    }
  }, [artistId])

  const albums = (shown?.albums ?? []).filter((album) => album.id !== albumId)
  const waiting = !failed && !shown?.complete
  const waitingLine = waiting ? <Waiting className="hintline" text={t('album.likeLoading')} /> : null
  if (albums.length === 0) return waitingLine
  return (
    <section aria-labelledby="album-like">
      <h2 className="sec" id="album-like" style={{ marginTop: 28 }}>
        {t('album.like')}
      </h2>
      {waitingLine}
      <div className="list">
        {albums.map((album) => (
          <AlbumListRow key={album.id} album={album} from="album" grab={grab} />
        ))}
      </div>
    </section>
  )
}
