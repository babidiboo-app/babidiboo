// The Albums and Songs tabs of an artist page: Sort and Filter menus (collapsed until opened) and
// an endless list that adds a page when the user reaches the bottom (SPEC L363-369).
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ALBUM_KINDS, SONG_KINDS, type AlbumKind, type BrowseSort, type BrowseView, type SongKind } from '@shared/types'
import { call } from '../../lib/babi'
import { PixelIcon } from '../../components/PixelIcon'
import type { Grab } from './grab'
import { ErrorNote } from './parts'
import { AlbumListRow, SongListRow } from './rows'

export type Kind = SongKind | AlbumKind

const SORTS: readonly BrowseSort[] = ['popular', 'newest', 'oldest', 'az']

export type BrowseTabName = 'albums' | 'songs'

interface Props {
  artistId: string
  tab: BrowseTabName
  sort: BrowseSort
  hidden: readonly Kind[]
  grab: Grab
  onSort(sort: BrowseSort): void
  onHidden(hidden: Kind[]): void
}

interface Page {
  view: BrowseView
  songs: BrowseView['songs']
  albums: BrowseView['albums']
}

export function BrowseTab({ artistId, tab, sort, hidden, grab, onSort, onHidden }: Props) {
  const { t } = useTranslation('music')
  const [page, setPage] = useState<Page | null>(null)
  const [error, setError] = useState<unknown>(null)
  const [loading, setLoading] = useState(true)
  const generation = useRef(0)
  const loadingMore = useRef(false)
  // The list restarts only when the set of hidden kinds changes, not on every new array.
  const hiddenKey = [...hidden].sort().join('|')
  const hiddenNow = useRef(hidden)
  hiddenNow.current = hidden

  const fetchPage = useCallback(
    async (offset: number, previous: Page | null) => {
      const ticket = offset === 0 ? ++generation.current : generation.current
      loadingMore.current = true
      setLoading(true)
      setError(null)
      try {
        const view = await call('music.browse', { artistId, tab, sort, hiddenKinds: [...hiddenNow.current], offset })
        if (ticket !== generation.current) return
        setPage({
          view,
          songs: [...(previous?.songs ?? []), ...view.songs],
          albums: [...(previous?.albums ?? []), ...view.albums]
        })
      } catch (e) {
        if (ticket === generation.current) setError(e)
      } finally {
        if (ticket === generation.current) {
          loadingMore.current = false
          setLoading(false)
        }
      }
    },
    [artistId, tab, sort, hiddenKey]
  )

  // A new sort or filter starts the list over from the top.
  useEffect(() => {
    setPage(null)
    void fetchPage(0, null)
    return () => {
      generation.current++
      loadingMore.current = false
    }
  }, [fetchPage])

  const more = useCallback(() => {
    if (!page || !page.view.hasMore || loadingMore.current) return
    void fetchPage(page.view.nextOffset, page)
  }, [page, fetchPage])

  const shown = tab === 'albums' ? (page?.albums.length ?? 0) : (page?.songs.length ?? 0)
  const total = page?.view.total ?? 0

  return (
    <>
      <Tools tab={tab} sort={sort} hidden={hidden} counts={page?.view.kindCounts ?? null} onSort={onSort} onHidden={onHidden}>
        {page ? <span className="count">{t('artist.showing', { shown, total })}</span> : null}
      </Tools>
      {error ? <ErrorNote error={error} onRetry={() => void fetchPage(page?.view.nextOffset ?? 0, page)} /> : null}
      {page && shown === 0 && !loading ? <p className="empty">{t('artist.empty')}</p> : null}
      {page && shown > 0 ? (
        <div className="list">
          {tab === 'albums'
            ? page.albums.map((album) => <AlbumListRow key={album.id} album={album} from="artist" grab={grab} />)
            : page.songs.map((song) => <SongListRow key={song.id} song={song} from="artist" grab={grab} />)}
        </div>
      ) : null}
      {loading ? (
        <p className="more" role="status">
          {t('loading')}
        </p>
      ) : null}
      {page && !loading && !error && page.view.hasMore ? <Sentinel itemCount={shown} onReach={more} /> : null}
      {page && !loading && !page.view.hasMore && shown > 0 ? <p className="more">{t('artist.end')}</p> : null}
    </>
  )
}

/** Calls onReach whenever the bottom of the list scrolls into view; re-armed after each page. */
function Sentinel({ itemCount, onReach }: { itemCount: number; onReach(): void }) {
  const { t } = useTranslation('music')
  const node = useRef<HTMLDivElement>(null)
  const reach = useRef(onReach)
  reach.current = onReach
  useEffect(() => {
    const el = node.current
    if (!el || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) reach.current()
      },
      { root: el.closest('#scroll'), rootMargin: '0px 0px 30px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [itemCount])
  return (
    <div className="more" ref={node}>
      {t('artist.more')}
    </div>
  )
}

interface ToolsProps {
  tab: BrowseTabName
  sort: BrowseSort
  hidden: readonly Kind[]
  counts: Record<string, number> | null
  onSort(sort: BrowseSort): void
  onHidden(hidden: Kind[]): void
  children: React.ReactNode
}

type Open = 'sort' | 'filter' | null

function Tools({ tab, sort, hidden, counts, onSort, onHidden, children }: ToolsProps) {
  const { t } = useTranslation('music')
  const [open, setOpen] = useState<Open>(null)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()

  // Clicking anywhere else, or Escape, closes whichever panel is open.
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(null)
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(null)
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const kinds: readonly Kind[] = tab === 'albums' ? ALBUM_KINDS : SONG_KINDS
  const present = kinds.filter((k) => (counts?.[k] ?? 0) > 0)
  const hiddenCount = present.filter((k) => hidden.includes(k)).length
  const toggle = (kind: Kind, show: boolean) =>
    onHidden(show ? hidden.filter((k) => k !== kind) : [...hidden, kind])

  return (
    <div className="tools" ref={root}>
      <span className="pw">
        <button
          className="btn sm"
          aria-expanded={open === 'sort'}
          aria-haspopup="menu"
          aria-controls={`${id}-sort`}
          onClick={() => setOpen(open === 'sort' ? null : 'sort')}
        >
          {t('artist.sortBy', { sort: t(`artist.sort.${sort}`) })} <span aria-hidden="true">&#9662;</span>
        </button>
        {open === 'sort' ? (
          <div className="pop" role="menu" id={`${id}-sort`}>
            {SORTS.map((option) => (
              <button
                key={option}
                className="pick"
                role="menuitemradio"
                aria-checked={option === sort}
                onClick={() => {
                  setOpen(null)
                  onSort(option)
                }}
              >
                {option === sort ? <PixelIcon name="check" size={12} /> : null}
                {t(`artist.sort.${option}`)}
              </button>
            ))}
          </div>
        ) : null}
      </span>
      <span className="pw">
        <button
          className="btn sm"
          aria-expanded={open === 'filter'}
          aria-controls={`${id}-filter`}
          onClick={() => setOpen(open === 'filter' ? null : 'filter')}
        >
          {hiddenCount ? t('artist.hidden', { count: hiddenCount }) : t('artist.filter')} <span aria-hidden="true">&#9662;</span>
        </button>
        {open === 'filter' ? (
          <div className="pop" id={`${id}-filter`} role="group" aria-label={t('artist.showKinds')}>
            <h4>{t('artist.showKinds')}</h4>
            {present.map((kind) => (
              <label className="opt" key={kind}>
                <input type="checkbox" checked={!hidden.includes(kind)} onChange={(e) => toggle(kind, e.target.checked)} />
                <span>{t(`kind.${kind}`, { defaultValue: kind })}</span>
                <span className="c">{counts?.[kind]}</span>
              </label>
            ))}
            <button className="btn sm" onClick={() => onHidden([])}>
              {t('artist.showAll')}
            </button>
          </div>
        ) : null}
      </span>
      {children}
    </div>
  )
}
