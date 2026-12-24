// Test harness for the music screens: a fake window.babi, the screens behind the real router, and
// row builders. Used only by *.test.tsx files in this folder.
import { act, render } from '@testing-library/react'
import { useEffect, useRef } from 'react'
import { I18nextProvider } from 'react-i18next'
import { vi } from 'vitest'
import { AppError } from '@shared/errors'
import type { Method, Req, Res } from '@shared/ipc/contract'
import type { EventMap, EventName } from '@shared/ipc/events'
import type { AlbumRow, AlbumView, ArtistView, BrowseView, SongRow, SongView } from '@shared/types'
import { defaultSettings } from '@shared/types'
import { NavProvider, useNav, type Screen } from '../../app/nav'
import { DownloadActivityProvider } from '../../lib/DownloadActivity'
import { createI18n } from '../../lib/i18n'
import { AlbumScreen, ArtistScreen, MusicScreen, SongScreen } from './index'

type Handler<M extends Method> = (req: Req<M>) => Res<M> | Promise<Res<M>>
export type Handlers = { [M in Method]?: Handler<M> }

export class FakeBabi {
  calls: Array<{ method: string; req: unknown }> = []
  private listeners = new Map<string, Set<(payload: never) => void>>()

  constructor(private handlers: Handlers) {
    window.babi = {
      call: vi.fn(async (method: string, req: unknown) => {
        this.calls.push({ method, req })
        const handler = (this.handlers as Record<string, ((r: unknown) => unknown) | undefined>)[method]
        if (!handler) return { ok: false as const, error: { code: 'NOT_IMPLEMENTED' as const, message: method } }
        try {
          return { ok: true as const, value: await handler(req) }
        } catch (e) {
          if (e instanceof AppError) return { ok: false as const, error: e.toPayload() }
          throw e
        }
      }),
      on: vi.fn((event: EventName, listener: (payload: never) => void) => {
        const set = this.listeners.get(event) ?? new Set()
        set.add(listener)
        this.listeners.set(event, set)
        return () => set.delete(listener)
      })
    } as unknown as Window['babi']
  }

  /** Requests made to one method, in order. */
  to<M extends Method>(method: M): Array<Req<M>> {
    return this.calls.filter((c) => c.method === method).map((c) => c.req as Req<M>)
  }

  emit<E extends EventName>(event: E, payload: EventMap[E]): void {
    act(() => {
      for (const listener of this.listeners.get(event) ?? []) listener(payload as never)
    })
  }
}

const SCREEN_OF: Partial<Record<Screen, () => React.JSX.Element>> = {
  music: MusicScreen,
  artist: ArtistScreen,
  song: SongScreen,
  album: AlbumScreen
}

function Router({ start }: { start?: { screen: Screen; params: Record<string, string> } }) {
  const nav = useNav()
  const started = useRef(false)
  useEffect(() => {
    if (start && !started.current) {
      started.current = true
      nav.go(start.screen, start.params)
    }
  }, [nav, start])
  const Current = SCREEN_OF[nav.place.screen]
  if (!Current) {
    return (
      <div data-testid="elsewhere" data-screen={nav.place.screen} data-params={JSON.stringify(nav.place.params)} />
    )
  }
  return <Current key={`${nav.place.screen}:${JSON.stringify(nav.place.params)}`} />
}

export function mountMusic(handlers: Handlers, start?: { screen: Screen; params: Record<string, string> }) {
  const babi = new FakeBabi({
    'settings.get': () => defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' }),
    'downloads.list': () => [],
    // The tab's picks before any search: none unless the test brings some.
    'music.recommended': () => ({ basis: 'popular', albums: [], artists: [], complete: true }),
    // The artist and album pages' "like this" sections: none unless the test brings some.
    'music.similarArtists': () => [],
    'music.albumsLike': ({ artistId }) => ({ artistId, albums: [], complete: true }),
    ...handlers
  })
  const view = render(
    <I18nextProvider i18n={createI18n('en')}>
      <NavProvider initial="music">
        <DownloadActivityProvider>
          <div id="app">
            <Router start={start} />
          </div>
        </DownloadActivityProvider>
      </NavProvider>
    </I18nextProvider>
  )
  return { babi, ...view }
}

/** A promise settled by hand, to hold an answer back (the web tsconfig predates Promise.withResolvers). */
export function gate<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

export const ID = {
  artist: '11111111-1111-4111-8111-111111111111',
  album: '22222222-2222-4222-8222-222222222222',
  album2: '33333333-3333-4333-8333-333333333333',
  song: '44444444-4444-4444-8444-444444444444'
}

export function song(over: Partial<SongRow> = {}): SongRow {
  return {
    id: ID.song,
    title: 'Numb',
    kind: 'Original',
    versionOf: null,
    artist: 'Linkin Park',
    artistId: ID.artist,
    album: 'Meteora',
    albumId: ID.album,
    albumType: 'Album',
    year: '2003',
    lengthMs: 187000,
    listens: 2_621_782,
    coverUrl: 'babi-img://music/cover/' + ID.album,
    mark: 'none',
    ...over
  }
}

export function album(over: Partial<AlbumRow> = {}): AlbumRow {
  return {
    id: ID.album,
    title: 'Meteora',
    artist: 'Linkin Park',
    artistId: ID.artist,
    type: 'Album',
    kind: 'Studio',
    year: '2003',
    listens: 1_380_000,
    coverUrl: null,
    mark: 'none',
    ...over
  }
}

export function artistView(over: Partial<ArtistView> = {}): ArtistView {
  return {
    id: ID.artist,
    name: 'Linkin Park',
    about: 'American rock band',
    active: '1996 – 2017',
    pictureUrl: null,
    mark: 'partly',
    popular: [song()],
    albumCount: 8,
    songCount: 339,
    albumsComplete: over.complete ?? true,
    complete: true,
    ...over
  }
}

export function browseView(over: Partial<BrowseView> = {}): BrowseView {
  return {
    tab: 'albums',
    songs: [],
    albums: [],
    total: 0,
    hasMore: false,
    nextOffset: 0,
    kindCounts: {},
    hiddenKinds: [],
    ...over
  }
}

export function songView(over: Partial<SongView> = {}): SongView {
  return {
    id: ID.song,
    title: 'Numb',
    kind: 'Original',
    artist: 'Linkin Park',
    artistId: ID.artist,
    lengthMs: 187000,
    firstReleased: '2003-03-24',
    listens: 2_621_782,
    coverUrl: null,
    mark: 'none',
    albums: [
      { id: ID.album, title: 'Meteora', type: 'Album', kind: 'Studio', year: '2003', coverUrl: null, original: true, downloaded: false },
      { id: ID.album2, title: 'Numb', type: 'Single', kind: 'Studio', year: '2003', coverUrl: null, original: false, downloaded: true }
    ],
    ...over
  }
}

export function albumView(over: Partial<AlbumView> = {}): AlbumView {
  return {
    id: ID.album,
    title: 'Meteora',
    artist: 'Linkin Park',
    artistId: ID.artist,
    type: 'Album',
    kind: 'Studio',
    year: '2003',
    listens: 1_380_000,
    coverUrl: null,
    mark: 'partly',
    tracks: [
      { disc: 1, number: '1', position: 1, title: 'Foreword', lengthMs: 13000, recordingId: '55555555-5555-4555-8555-555555555551', listens: 0, mark: 'downloaded' },
      { disc: 1, number: '13', position: 13, title: 'Numb', lengthMs: 187000, recordingId: ID.song, listens: 2_621_782, mark: 'none' }
    ],
    ...over
  }
}
