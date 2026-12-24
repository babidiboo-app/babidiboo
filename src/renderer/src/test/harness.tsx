// Test harness for screens: a fake main process behind window.babi, and the real nav + screen
// registry + translations around it. Not imported by the app.
import type { ReactNode } from 'react'
import { render, screen, waitFor } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { expect, vi } from 'vitest'
import { AppError } from '@shared/errors'
import type { Method, Req, Res } from '@shared/ipc/contract'
import type { EventMap, EventName } from '@shared/ipc/events'
import type { Language, Mark, MovieHit, ShowHit } from '@shared/types'
import { NavProvider, useNav, type Tab } from '../app/nav'
import { forgetEverything, GrabScope } from '../components/media'
import { DownloadActivityProvider } from '../lib/DownloadActivity'
import { createI18n } from '../lib/i18n'
import { SCREENS } from '../screens'

type Handlers = { [M in Method]?: (payload: Req<M>) => Res<M> | Promise<Res<M>> }

export interface FakeMain {
  /** Every call made so far, in order. */
  calls: { method: string; payload: unknown }[]
  /** Payloads of the calls to one method. */
  payloads(method: Method): unknown[]
  /** Deliver an event as main would. */
  emit<E extends EventName>(event: E, payload: EventMap[E]): void
}

/** Installs window.babi. A method without a handler fails like an unbuilt service would. */
export function fakeMain(handlers: Handlers): FakeMain {
  const calls: FakeMain['calls'] = []
  const listeners = new Map<string, Set<(payload: never) => void>>()
  const past: Record<string, string[]> = {}
  const pastSearches = (method: Method, payload: unknown) => {
    const { kind = '', query = '' } = payload as { kind?: string; query?: string }
    const others = (past[kind] ?? []).filter((q) => q.toLowerCase() !== query.trim().toLowerCase())
    if (method === 'searchHistory.add') past[kind] = [query.trim(), ...others]
    else if (method === 'searchHistory.remove') past[kind] = others
    else if (method === 'searchHistory.clear') for (const k of Object.keys(past)) delete past[k]
    return method === 'searchHistory.clear' ? undefined : (past[kind] ?? [])
  }
  window.babi = {
    call: vi.fn(async (method: Method, payload: unknown) => {
      const handler = handlers[method] as ((p: unknown) => unknown) | undefined
      // The app loads the download list once at start, whatever the screen: an empty one, not a "call" the test made.
      if (method === 'downloads.list' && !handler) return { ok: true, value: [] }
      // The search boxes keep their tab's past searches: a quiet in-memory store unless the test brings its own.
      if (method.startsWith('searchHistory.') && !handler) return { ok: true, value: pastSearches(method, payload) }
      // Screens report the errors they show to main's log: not a call the test made.
      if (method === 'app.reportError' && !handler) return { ok: true, value: undefined }
      // Each tab asks for its picks before any search: nothing to show, not a call the test made.
      if (method.endsWith('.recommended') && !handler)
        return { ok: true, value: method === 'music.recommended' ? { basis: 'popular', albums: [], artists: [], complete: true } : { basis: 'popular', items: [] } }
      // A details page asks for titles like it once it is on screen: none, not a call the test made.
      if ((method === 'movies.like' || method === 'tv.like') && !handler) return { ok: true, value: [] }
      // Video Auto first asks main whether to show the languages window: not asked, unless the test brings its own.
      if (method === 'grab.languages' && !handler)
        return { ok: true, value: { ask: false, title: '', originalLanguage: null, mine: { audio: [{ lang: 'en', need: 'must' }], playsFirst: 'en', subtitles: [] }, previous: null } }
      calls.push({ method, payload })
      if (!handler) return { ok: false, error: { code: 'NOT_IMPLEMENTED', message: method } }
      try {
        return { ok: true, value: await handler(payload) }
      } catch (e) {
        if (e instanceof AppError) return { ok: false, error: e.toPayload() }
        throw e
      }
    }) as never,
    on: ((event: string, listener: (payload: never) => void) => {
      const set = listeners.get(event) ?? new Set()
      set.add(listener)
      listeners.set(event, set)
      return () => set.delete(listener)
    }) as never
  }
  return {
    calls,
    payloads: (method) => calls.filter((c) => c.method === method).map((c) => c.payload),
    emit: (event, payload) => listeners.get(event)?.forEach((l) => l(payload as never))
  }
}

function Host() {
  const { place } = useNav()
  const Screen = SCREENS[place.screen]
  return (
    <>
      <div data-testid="place">{`${place.screen}|${place.tab}`}</div>
      <Screen key={`${place.screen}:${JSON.stringify(place.params)}`} />
    </>
  )
}

/** The real screens inside the real router, starting on a tab. Each call starts with no remembered searches. */
export function renderScreens(initial: Tab, language: Language = 'en', beside?: ReactNode) {
  forgetEverything()
  return render(
    <I18nextProvider i18n={createI18n(language)}>
      <NavProvider initial={initial}>
        <DownloadActivityProvider>
          <GrabScope background>
            {beside}
            <Host />
          </GrabScope>
        </DownloadActivityProvider>
      </NavProvider>
    </I18nextProvider>
  )
}

/**
 * The open dialog, once it is ready for the keyboard. A dialog takes focus and starts listening for
 * Escape in the same effect, and React runs that effect a moment after the dialog is on screen: on a
 * busy machine a key pressed right after findByRole('dialog') lands before the listener exists.
 */
export async function findDialog(): Promise<HTMLElement> {
  const dialog = await screen.findByRole('dialog')
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
  return dialog
}

export function movieHit(over: Partial<MovieHit> = {}): MovieHit {
  return {
    tmdbId: 1,
    title: 'Dune',
    year: '2021',
    posterUrl: 'babi-img://tmdb/w342/dune.jpg',
    posterLanguage: null,
    rating: 7.8,
    tagline: 'It begins.',
    genres: ['Science Fiction'],
    releaseDate: '2021-09-15',
    notOut: false,
    mark: 'none' as Mark,
    ...over
  }
}

export function showHit(over: Partial<ShowHit> = {}): ShowHit {
  return {
    tmdbId: 10,
    title: 'The Bear',
    year: '2022',
    posterUrl: null,
    posterLanguage: null,
    rating: 8.6,
    status: 'Returning Series',
    network: 'FX',
    seasonCount: 3,
    episodeCount: 28,
    mark: 'none' as Mark,
    ...over
  }
}
