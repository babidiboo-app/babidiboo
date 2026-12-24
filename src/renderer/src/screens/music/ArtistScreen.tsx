// Artist page: header, then Popular songs | Albums | Songs. The first visit to a big artist is slow,
// so the page paints from music.artistProgress snapshots while the full load runs (SPEC L370).
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { DEFAULT_HIDDEN_ALBUM_KINDS, DEFAULT_HIDDEN_SONG_KINDS, type ArtistTab, type ArtistView, type BrowseSort, type Settings } from '@shared/types'
import { useNav } from '../../app/nav'
import { call, on } from '../../lib/babi'
import { BrowseTab, type Kind } from './BrowseTab'
import { useGrab } from './grab'
import { SimilarArtists } from './LikeThis'
import { BackLink, Cover, ErrorNote, MarkBadge, Waiting } from './parts'
import { SongListRow } from './rows'

const TABS: readonly ArtistTab[] = ['popular', 'albums', 'songs']

type Prefs = Settings['artistView']

const DEFAULT_PREFS: Prefs = {
  sort: { albums: 'popular', songs: 'popular' },
  hidden: { albums: [...DEFAULT_HIDDEN_ALBUM_KINDS], songs: [...DEFAULT_HIDDEN_SONG_KINDS] }
}

/** The artist, newest snapshot first: progress events while loading, the full page once it lands. */
function useArtist(id: string) {
  const [artist, setArtist] = useState<ArtistView | null>(null)
  const [done, setDone] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    let live = true
    let finished = false
    setArtist(null)
    setDone(false)
    setError(null)
    const off = on('music.artistProgress', (event) => {
      if (live && !finished && event.id === id) setArtist(event.artist)
    })
    call('music.artist', { id }).then(
      (full) => {
        if (!live) return
        finished = true
        setArtist(full)
        setDone(true)
      },
      (e: unknown) => live && setError(e)
    )
    return () => {
      live = false
      off()
    }
  }, [id, attempt])
  return { artist, done, error, retry: () => setAttempt((n) => n + 1) }
}

/** Sort and filter choices live in Settings so they survive restarts (Settings.artistView). */
function usePrefs() {
  const [prefs, setPrefs] = useState<Prefs | null>(null)
  const current = useRef<Prefs>(DEFAULT_PREFS)
  useEffect(() => {
    let live = true
    call('settings.get').then(
      (s) => live && ((current.current = s.artistView), setPrefs(s.artistView)),
      () => live && setPrefs(DEFAULT_PREFS)
    )
    return () => {
      live = false
    }
  }, [])
  const change = (tab: 'albums' | 'songs', part: { sort?: BrowseSort; hidden?: Kind[] }) => {
    const base = current.current
    const next = {
      sort: { ...base.sort, ...(part.sort ? { [tab]: part.sort } : {}) },
      hidden: { ...base.hidden, ...(part.hidden ? { [tab]: part.hidden } : {}) }
    } as Prefs
    current.current = next
    setPrefs(next)
    // Not remembering a pick is not worth interrupting the user for; the page already shows it.
    void call('settings.update', { patch: { artistView: next } }).catch(() => undefined)
  }
  return { prefs, change }
}

export function ArtistScreen() {
  const { t } = useTranslation('music')
  const nav = useNav()
  const id = String(nav.place.params.id ?? '')
  const grab = useGrab('artist')
  const { artist, done, error, retry } = useArtist(id)
  const { prefs, change } = usePrefs()
  const [tab, setTab] = useState<ArtistTab>('popular')

  if (error) {
    return (
      <div className="pad">
        <BackLink />
        <ErrorNote error={error} onRetry={retry} />
      </div>
    )
  }
  if (!artist) {
    return (
      <div className="pad">
        <BackLink />
        <Waiting text={t('artist.loading')} />
      </div>
    )
  }

  const ready = done || artist.complete
  // The album list comes in a few calls; the songs of a big artist take much longer.
  const albumsReady = ready || artist.albumsComplete
  return (
    <div className="pad">
      <BackLink />
      <div className="artist">
        <Cover src={artist.pictureUrl} size={112} alt={artist.name} />
        <div className="info">
          <h1 className="title">{artist.name}</h1>
          {artist.about ? <div className="mute">{artist.about}</div> : null}
          {artist.active ? <div className="mute">{artist.active}</div> : null}
          <div className="btns">
            <MarkBadge mark={artist.mark} />
          </div>
        </div>
      </div>
      {!albumsReady ? (
        <Waiting className="note tip" text={t('artist.gathering', { albums: artist.albumCount, songs: artist.songCount })} />
      ) : !ready ? (
        // Not a status line: the page is usable; only the Songs tab still fills in.
        <p className="note tip">{t('artist.gatheringSongs', { songs: artist.songCount })}</p>
      ) : null}
      {grab.ui}
      <div className="sticky">
        <div className="tabs" role="tablist">
          {TABS.map((name) => (
            <button
              key={name}
              className="tab"
              role="tab"
              aria-selected={tab === name}
              onClick={() => {
                setTab(name)
                // What this tab waits for goes first in MusicBrainz's line; a lost call only costs that order.
                call('music.artistTab', { id, tab: name }).catch(() => undefined)
              }}
            >
              <span className="cur" aria-hidden="true" />
              {t(`artist.tabs.${name}`)}
            </button>
          ))}
        </div>
      </div>
      <div role="tabpanel" style={{ paddingTop: 14 }}>
        {tab === 'popular' ? (
          <div className="list">
            {artist.popular.map((song) => (
              <SongListRow key={song.id} song={song} from="artist" grab={grab} />
            ))}
          </div>
        ) : !(tab === 'albums' ? albumsReady : ready) ? (
          <p className="empty">{t('artist.gatheringTab')}</p>
        ) : prefs ? (
          <BrowseTab
            key={tab}
            artistId={id}
            tab={tab}
            sort={prefs.sort[tab]}
            hidden={prefs.hidden[tab]}
            grab={grab}
            onSort={(sort) => change(tab, { sort })}
            onHidden={(hidden) => change(tab, { hidden })}
          />
        ) : null}
      </div>
      {/* Under Popular only (Albums and Songs scroll on and on); kept while hidden so a tab switch asks nothing again. */}
      <div hidden={tab !== 'popular'}>
        <SimilarArtists key={id} artistId={id} />
      </div>
    </div>
  )
}
