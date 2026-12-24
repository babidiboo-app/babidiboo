// Tiny in-app router: the current screen, its params, and a back stack. Screens never touch
// window.location (the app is one page loaded from disk).
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { setErrorPlace } from '../lib/reportError'

export type Screen =
  | 'movies'
  | 'movie'
  | 'interactive'
  | 'tv'
  | 'show'
  | 'music'
  | 'artist'
  | 'song'
  | 'album'
  | 'books'
  | 'book'
  | 'person'
  | 'genre'
  | 'downloads'
  | 'import'
  | 'settings'

export type Tab = 'movies' | 'tv' | 'music' | 'books' | 'downloads' | 'import' | 'settings'
export const TABS: readonly Tab[] = ['movies', 'tv', 'music', 'books', 'downloads', 'import', 'settings']

/** Screens that belong to the tab they were opened from: Interactive, and a person's or a genre's page. */
type Borrowed = 'interactive' | 'person' | 'genre'

/** Which menu tab is lit for each screen of its own. */
export const TAB_OF: Record<Exclude<Screen, Borrowed>, Tab> = {
  movies: 'movies',
  movie: 'movies',
  tv: 'tv',
  show: 'tv',
  music: 'music',
  artist: 'music',
  song: 'music',
  album: 'music',
  books: 'books',
  book: 'books',
  downloads: 'downloads',
  import: 'import',
  settings: 'settings'
}

export interface Place {
  screen: Screen
  params: Record<string, string | number>
  /** Lit tab; for a borrowed screen (Interactive, person, genre), the tab of the screen that opened it. */
  tab: Tab
}

interface Nav {
  place: Place
  /** Opens a screen inside the current flow (pushes on the back stack). */
  go(screen: Screen, params?: Place['params']): void
  /** Switches tab: clears the back stack. `params` open a spot inside it (Settings: `{ section }`). */
  tab(tab: Tab, params?: Place['params']): void
  back(): void
  canGoBack: boolean
}

const NavContext = createContext<Nav | null>(null)

export function NavProvider({ children, initial = 'movies' }: { children: ReactNode; initial?: Tab }) {
  const [stack, setStack] = useState<Place[]>([{ screen: initial, params: {}, tab: initial }])
  const place = stack[stack.length - 1]!
  const go = useCallback((screen: Screen, params: Place['params'] = {}) => {
    setStack((s) => {
      const from = s[s.length - 1]!
      const borrowed = screen === 'interactive' || screen === 'person' || screen === 'genre'
      return [...s, { screen, params, tab: borrowed ? from.tab : TAB_OF[screen] }]
    })
  }, [])
  const tab = useCallback((t: Tab, params: Place['params'] = {}) => setStack([{ screen: t, params, tab: t }]), [])
  const back = useCallback(() => setStack((s) => (s.length > 1 ? s.slice(0, -1) : s)), [])
  const value = useMemo(() => ({ place, go, tab, back, canGoBack: stack.length > 1 }), [place, go, tab, back, stack.length])
  // Error reports name the screen on view, with its params (an artist id, a movie id).
  useEffect(() => setErrorPlace(Object.keys(place.params).length ? `${place.screen} ${JSON.stringify(place.params)}` : place.screen), [place])
  return <NavContext.Provider value={value}>{children}</NavContext.Provider>
}

export function useNav(): Nav {
  const nav = useContext(NavContext)
  if (!nav) throw new Error('useNav outside NavProvider')
  return nav
}
