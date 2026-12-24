// Music tab: one box for songs, albums and artists; search runs on Enter (SPEC L304). A pasted Spotify,
// Deezer or YouTube Music link only says what the user wants: main makes it a list, matches it to the
// catalog and fetches it the usual way (SPEC "Music — links").
import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { AppError } from '@shared/errors'
import { isFound, pending } from '@shared/musicLists'
import type { AlbumRow, ImportItem, ListFound, MusicSearch, SongRow } from '@shared/types'
import { useNav } from '../../app/nav'
import { SearchBox } from '../../components/media'
import { call, on } from '../../lib/babi'
import { reportError } from '../../lib/reportError'
import { useListReview } from '../import/review'
import { joinParts } from './format'
import { useGrab, type Grab } from './grab'
import { Cover, Cursor, ErrorNote, MarkBadge, Waiting, isCancelled } from './parts'
import { Recommended, forgetRecommended } from './Recommended'
import { AlbumListRow, ArtistListRow, SongListRow } from './rows'

interface Remembered {
  text: string
  result: MusicSearch | null
  /** The list a pasted link became; main keeps its lines. */
  list: number | null
}

// The last search outlives the screen so Back from an artist or album lands on the same results.
let remembered: Remembered = { text: '', result: null, list: null }

export function forgetLastSearch(): void {
  remembered = { text: '', result: null, list: null }
  forgetRecommended()
}

/**
 * Pasted links go to main, which says in plain words when it is not a Spotify, Deezer or YouTube Music link:
 * a web address is no use as a catalog search anyway.
 */
export function isMusicLink(text: string): boolean {
  return (
    /^https?:\/\/[^\s/]+\.[^\s/]+/i.test(text) ||
    /^spotify:/i.test(text) ||
    /^(?:www\.|m\.)?(?:open\.spotify\.com|(?:link\.)?deezer\.com|deezer\.page\.link|(?:music\.)?youtube\.com|youtu\.be)\//i.test(text)
  )
}

type LinkGuess = 'link' | 'song' | 'album' | 'playlist'

/** What the link most likely points at, for the line shown while main reads it. */
function guessKind(url: string): LinkGuess {
  if (/\/playlist|[?&]list=/i.test(url) && !/[?&]v=/i.test(url)) return 'playlist'
  if (/\/album|browse\/MPREb|:album:/i.test(url)) return 'album'
  if (/\/track|[?&]v=|:track:/i.test(url)) return 'song'
  return 'link'
}

/** The sections that have rows, the one holding the exact answer first (the artist, for an artist query). */
function sections(result: MusicSearch): MusicSearch['lead'][] {
  const filled = (['songs', 'albums', 'artists'] as const).filter((s) => result[s].length > 0)
  return [...filled.filter((s) => s === result.lead), ...filled.filter((s) => s !== result.lead)]
}

/** A list line the catalog did not find, searched by hand so the user can pick its match. */
interface Choosing {
  listId: number
  item: Pick<ImportItem, 'key' | 'kind' | 'artist' | 'title'>
  /** Opened from Import: the pick goes back there. */
  back: boolean
}

function songMatch(s: SongRow): ListFound {
  return {
    status: 'found',
    target: { kind: 'song', recordingId: s.id, albumId: s.albumId },
    title: s.title,
    artist: s.artist,
    album: s.album || null,
    albumId: s.albumId,
    artistId: s.artistId,
    coverUrl: s.coverUrl,
    mark: s.mark
  }
}

function albumMatch(a: AlbumRow): ListFound {
  return {
    status: 'found',
    target: { kind: 'album', albumId: a.id },
    title: a.title,
    artist: a.artist,
    album: null,
    albumId: a.id,
    artistId: a.artistId,
    coverUrl: a.coverUrl,
    mark: a.mark
  }
}

/** Import sends a line here to be searched by hand: `{ chooseList, key, kind, artist, title }`. */
function choosingFrom(params: Record<string, string | number>): Choosing | null {
  const { chooseList, key, kind, artist, title } = params
  if (typeof chooseList !== 'number' || typeof key !== 'string') return null
  return {
    listId: chooseList,
    item: { key, kind: kind === 'album' ? 'album' : 'song', artist: String(artist ?? ''), title: String(title ?? '') },
    back: true
  }
}

const queryOf = (item: Choosing['item']) => `${item.artist} ${item.title}`.trim()

export function MusicScreen() {
  const { t } = useTranslation('music')
  const nav = useNav()
  const grab = useGrab('music')
  const [choosing, setChoosing] = useState<Choosing | null>(() => choosingFrom(nav.place.params))
  const [text, setText] = useState(() => (choosing ? queryOf(choosing.item) : remembered.text))
  // Bumped to put new words in the search box from outside it (a playlist line searched by hand).
  const [boxKey, setBoxKey] = useState(0)
  const [result, setResult] = useState<MusicSearch | null>(choosing ? null : remembered.result)
  // A notice or the Downloads tab opens a list by its id.
  const [listId, setListId] = useState<number | null>(() => {
    if (choosing) return null
    const asked = nav.place.params.list
    return typeof asked === 'number' ? asked : remembered.list
  })
  const [searching, setSearching] = useState(false)
  const [reading, setReading] = useState<LinkGuess | null>(null)
  const [error, setError] = useState<unknown>(null)
  // Main's own words for a link it cannot read (another site, or nothing there).
  const [linkProblem, setLinkProblem] = useState<string | null>(null)
  const latest = useRef(0)
  // The query of the search under way, so its progress shows and an older one's does not.
  const asking = useRef<string | null>(null)

  useEffect(() => {
    if (!choosing?.back) remembered = { text, result, list: listId }
  }, [text, result, listId, choosing])

  // Each section shows as soon as it arrives; the Waiting line stays until the search is done.
  useEffect(() => on('music.searchProgress', (event) => {
    if (event.query === asking.current) setResult(event.result)
  }), [])

  const readLink = async (url: string) => {
    const ticket = ++latest.current
    asking.current = null
    setSearching(false)
    setReading(guessKind(url))
    setError(null)
    setLinkProblem(null)
    setResult(null)
    setListId(null)
    setChoosing(null)
    try {
      const contents = await call('import.link', { url })
      if (ticket !== latest.current) return
      const list = await call('lists.start', { contents })
      if (ticket === latest.current) setListId(list.id)
    } catch (e) {
      if (ticket !== latest.current || isCancelled(e)) return
      if (e instanceof AppError && (e.code === 'INVALID_REQUEST' || e.code === 'NOT_FOUND')) setLinkProblem(e.message)
      else setError(e)
    } finally {
      if (ticket === latest.current) setReading(null)
    }
  }

  /** A search for a list line keeps the list; any other search leaves it. */
  const search = async (query: string, forLine = false) => {
    if (isMusicLink(query)) return readLink(query)
    const ticket = ++latest.current
    asking.current = query
    setSearching(true)
    setReading(null)
    setError(null)
    setLinkProblem(null)
    setResult(null)
    if (!forLine) {
      setListId(null)
      setChoosing(null)
    }
    try {
      const found = await call('music.search', { query })
      if (ticket === latest.current) setResult(found)
    } catch (e) {
      // Dropped because another music page opened since: not a failure.
      if (ticket === latest.current && !isCancelled(e)) {
        setResult(null)
        setError(e)
      }
    } finally {
      if (ticket === latest.current) {
        asking.current = null
        setSearching(false)
      }
    }
  }

  // A line sent from Import is searched as the screen opens.
  useEffect(() => {
    if (choosing?.back) void search(queryOf(choosing.item), true)
  }, [])

  // Clearing the box goes back to the picks shown before any search.
  const typed = (value: string) => {
    setText(value)
    if (value.trim() !== '') return
    latest.current++
    asking.current = null
    setSearching(false)
    setReading(null)
    setError(null)
    setLinkProblem(null)
    setResult(null)
    setListId(null)
    setChoosing(null)
  }

  /** A list line the catalog did not find, searched like typed: its artist and title in the box. */
  const searchByHand = (item: ImportItem) => {
    if (listId === null) return
    const query = queryOf(item)
    setChoosing({ listId, item, back: false })
    setText(query)
    setBoxKey((k) => k + 1)
    void search(query, true)
  }

  /** Ends a search by hand: back to the list it came from. */
  const doneChoosing = () => {
    if (choosing?.back) return nav.back()
    latest.current++
    setChoosing(null)
    setResult(null)
    setError(null)
    setText('')
    setBoxKey((k) => k + 1)
  }

  const use = (match: ListFound) => {
    if (!choosing) return
    call('lists.choose', { id: choosing.listId, key: choosing.item.key, match }).then(doneChoosing, reportError)
  }

  const nothing = result && !result.songs.length && !result.albums.length && !result.artists.length

  return (
    <div className="pad">
      <header className="ph">
        <div>
          <h1 className="title">{t('title')}</h1>
          <p>{t('sub')}</p>
        </div>
      </header>
      <SearchBox
        key={boxKey}
        id="q-music"
        kind="music"
        label={t('searchLabel')}
        initial={text}
        busy={searching || !!reading}
        onType={typed}
        onSearch={(query) => void search(query, choosing !== null && !isMusicLink(query))}
        remember={(query) => !isMusicLink(query)}
        maxLength={2000}
      />
      {result?.needsArtistHint ? <p className="hintline">{t('hint')}</p> : null}
      {grab.ui}
      {searching ? <Waiting text={t('searching')} /> : null}
      {reading ? <Waiting text={t(`link.reading.${reading}`)} /> : null}
      {error ? <ErrorNote error={error} onRetry={() => void search(text.trim(), choosing !== null)} /> : null}
      {linkProblem ? (
        <p className="note" role="alert">
          {linkProblem}
        </p>
      ) : null}
      {choosing ? (
        <Pick choosing={choosing} result={result} searching={searching} onUse={use} onCancel={doneChoosing} />
      ) : (
        <>
          {listId !== null ? <LinkView listId={listId} grab={grab} searchByHand={searchByHand} /> : null}
          {!searching && nothing ? <p className="empty">{t('notFound', { query: result.query })}</p> : null}
          {result && !nothing ? (
            <>
              {sections(result).map((section) =>
                section === 'songs' ? (
                  <section key={section}>
                    <h2 className="sec">{t('sections.songs')}</h2>
                    <div className="list">
                      {result.songs.map((song) => (
                        <SongListRow key={song.id} song={song} from="music" grab={grab} showArtist />
                      ))}
                    </div>
                  </section>
                ) : section === 'albums' ? (
                  <section key={section}>
                    <h2 className="sec">{t('sections.albums')}</h2>
                    <div className="list">
                      {result.albums.map((album) => (
                        <AlbumListRow key={album.id} album={album} from="music" grab={grab} />
                      ))}
                    </div>
                  </section>
                ) : (
                  <section key={section}>
                    <h2 className="sec">{t('sections.artists')}</h2>
                    <div className="list">
                      {result.artists.map((artist) => (
                        <ArtistListRow key={artist.id} artist={artist} from="music" />
                      ))}
                    </div>
                  </section>
                )
              )}
            </>
          ) : null}
          {!result && listId === null && !searching && !reading && !error && !linkProblem ? <Recommended grab={grab} /> : null}
        </>
      )}
    </div>
  )
}

interface PickProps {
  choosing: Choosing
  result: MusicSearch | null
  searching: boolean
  onUse: (match: ListFound) => void
  onCancel: () => void
}

/** The search results for a line searched by hand, each with "Use this": the line takes it as its match. */
function Pick({ choosing, result, searching, onUse, onCancel }: PickProps) {
  const { t } = useTranslation('music')
  const { item } = choosing
  const rows =
    result === null
      ? []
      : item.kind === 'album'
        ? result.albums.map((a) => ({ row: a, sub: joinParts([a.artist, a.type, a.year]), match: albumMatch(a) }))
        : result.songs.map((s) => ({ row: s, sub: joinParts([s.artist, s.album, s.year]), match: songMatch(s) }))
  return (
    <section>
      <h2 className="sec">{t('choose.title', { title: item.title, artist: item.artist })}</h2>
      <p className="mute">{t('choose.sub')}</p>
      {!searching && result && !rows.length ? <p className="empty">{t('choose.none')}</p> : null}
      <div className="list">
        {rows.map((r) => (
          <div key={r.row.id} className="row">
            <Cursor />
            <Cover src={r.row.coverUrl} size={48} />
            <div className="grow">
              <div className="nm">{r.row.title}</div>
              <div className="sub">{r.sub}</div>
            </div>
            <MarkBadge mark={r.row.mark} />
            <div className="acts">
              <button type="button" className="btn sm" onClick={() => onUse(r.match)}>
                {t('choose.use')}
              </button>
            </div>
          </div>
        ))}
      </div>
      <p>
        <button type="button" className="btn sm" onClick={onCancel}>
          {t('choose.cancel')}
        </button>
      </p>
    </section>
  )
}

interface LinkViewProps {
  listId: number
  grab: Grab
  searchByHand: (item: ImportItem) => void
}

/**
 * A song or album link: the catalog's row for it, with the usual Auto and Choose buttons. A playlist link
 * (or a song found only on YouTube Music): the checklist of its songs, and a playlist file listing them in
 * the service's order.
 */
function LinkView({ listId, grab, searchByHand }: LinkViewProps) {
  const { t } = useTranslation('music')
  const { t: ti } = useTranslation('import')
  const review = useListReview(listId, { from: 'music', searchByHand })
  const { list } = review

  if (review.gone) return <p className="empty">{t('link.gone')}</p>
  if (!list) return null
  const service = t(`link.service.${list.source}`)

  const first = list.items[0]
  const line = first && review.lineOf(first.key)
  const c = line?.check
  if (list.kind !== 'playlist' && first && c?.status !== 'ytm') {
    if (pending(c)) return <Waiting text={t(line?.busySince != null ? 'link.busy' : 'link.matching')} />
    if (c?.status === 'notFound') return <p className="empty">{t('link.notFound', { title: first.title, artist: first.artist })}</p>
    if (!isFound(c))
      return (
        <div className="note" role="alert">
          <p>{t('link.failed', { title: first.title })}</p>
          <p>
            <button type="button" className="btn sm" onClick={() => review.retry(first.key)}>
              {t('retry')}
            </button>
          </p>
        </div>
      )
    return (
      <div className="list">
        {c.target.kind === 'song' ? (
          <SongListRow
            song={{
              id: c.target.recordingId,
              title: c.title,
              kind: 'Original',
              versionOf: null,
              artist: c.artist,
              artistId: c.artistId,
              album: c.album ?? '',
              albumId: c.target.albumId,
              albumType: '',
              year: '',
              lengthMs: null,
              listens: 0,
              coverUrl: c.coverUrl,
              mark: c.mark
            }}
            from="music"
            grab={grab}
            showArtist
          />
        ) : (
          <AlbumListRow
            album={{ id: c.albumId, title: c.title, artist: c.artist, artistId: c.artistId, type: '', kind: 'Studio', year: '', listens: 0, coverUrl: c.coverUrl, mark: c.mark }}
            from="music"
            grab={grab}
          />
        )}
      </div>
    )
  }

  const { sending } = review
  return (
    <div className="import">
      <h2 className="sec">{list.name}</h2>
      <p className="mute">{t('link.from', { service, count: list.items.length })}</p>
      {list.unread ? <p className="mute">{t('link.unread', { service, count: list.unread })}</p> : null}
      {review.summary.length > 0 && <p className="import-sum">{review.summary.join(' · ')}</p>}
      {review.progress}
      <div className="list-filters import-filters">
        <button type="button" className="btn sm" onClick={() => review.selectAll(list.items)} disabled={!!sending}>
          {ti('selectAll')}
        </button>
        <button type="button" className="btn sm" onClick={() => review.selectNone(list.items)} disabled={!!sending}>
          {ti('selectNone')}
        </button>
      </div>
      <ul className="list">{review.all.map(review.row)}</ul>
      {review.feedback}
      {list.kind === 'playlist' ? <p className="mute">{t('link.playlistFile', { name: list.name })}</p> : null}
      <footer className="import-foot">
        <button type="button" className="btn pri" onClick={review.download} disabled={!review.ticked}>
          {t('link.download', { count: review.ticked })}
        </button>
      </footer>
    </div>
  )
}
