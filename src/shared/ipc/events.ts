// main→renderer event streams. Main emits through the EventBus (src/main/app/events.ts);
// the renderer listens with on() from src/renderer/src/lib/babi.ts.
import type {
  AlbumAlternatives,
  AlbumsLike,
  ArtistView,
  DownloadRow,
  GrabTarget,
  IndexerAccount,
  LibraryProgress,
  ListLinesChange,
  ListSummary,
  MusicRecommended,
  MusicSearch,
  Note,
  SongView,
  Settings,
  SignupView,
  UpdatePrompt,
  UpdateStatus
} from '../types'

export interface EventMap {
  /** A row was added or changed (state, progress ≥1 % step, stage, speed/ETA refresh, failure). Throttled to ≤4/s per row. */
  'downloads.updated': DownloadRow
  /** A row left the list (cleared or cancelled). */
  'downloads.removed': { id: number }
  /** A notice for the message bar / corner notes. */
  'notes.push': Note
  /** Newer snapshot of an artist page while its first slow load runs. */
  'music.artistProgress': { id: string; artist: ArtistView }
  /** What a music search has found so far, sent each time a section (songs, albums, artists) arrives. */
  'music.searchProgress': { query: string; result: MusicSearch }
  /** The Music tab's recommendations so far, sent each time a part of them arrives. */
  'music.recommendedProgress': MusicRecommended
  /** An album page's "Albums from artists like this one" so far, sent each time an artist's albums arrive. */
  'music.albumsLikeProgress': AlbumsLike
  /** A song page as soon as its recording is known, before the other albums it is on and its plays. */
  'music.songProgress': { id: string; song: SongView }
  /**
   * MusicBrainz answered "busy" and the music catalog will ask again after a pause (true, sent on each
   * pause), or it answers again (false). Music screens still loading say so instead of a bare "Loading…".
   */
  'music.busy': { busy: boolean }
  /** Settings changed (from any window or a background event). */
  'settings.changed': Settings
  /** A site was added or its account saved, from a form or from the sign-up window. Never holds the details. */
  'indexers.accountSaved': IndexerAccount
  /** The sign-up window moved on: its step, the site's page, or the connection. Never holds a key. */
  'signup.changed': SignupView
  'updates.status': UpdateStatus
  /** An update window should open (deb/rpm/pacman, macOS; never after a check started in Settings). */
  'updates.prompt': UpdatePrompt
  /** A site needs the "I am human" check: the app draws a box for it, and main lays the site's page in it (check.place). */
  'cloudflare.check': { site: string; state: 'shown' | 'passed' | 'failed' }
  /**
   * Where a request stands while main waits on several sites (Auto, and Interactive's list loading), so
   * the screen can show it: asking the sites ('searching'), or, for Auto, giving the sites that wait
   * for a check time to answer ('waiting'). 'over' = the request is answered.
   * `total` sites are asked, `done` of them have answered, failed or been given up on (a site left out
   * for a check is not done, so done === total only when truly settled); `searching` and `checks`
   * name the ones still out. `pickAt` (epoch ms) is when Auto stops waiting and picks, only in 'waiting'.
   */
  'grab.progress': { target: GrabTarget; phase: 'searching' | 'waiting' | 'over'; total: number; done: number; searching: string[]; checks: string[]; pickAt: number | null }
  /** The albums with an album's songs confirmed so far, sent each time one more is found (grab.albumAlternatives). */
  'grab.albumAlternativesProgress': AlbumAlternatives
  /** Tidying the films and episodes downloaded before went one file further (the one-time library window). */
  'tracks.libraryProgress': LibraryProgress
  /** Lines of a music list changed (matched, sent to Auto, downloaded…): only those lines, by item key. */
  'lists.lines': ListLinesChange
  /** A music list was made or changed: its counts, sent after each change (the Downloads tab, the list screens). */
  'lists.changed': ListSummary
  /** A music list was forgotten, or left behind by a newer one that replaced it. */
  'lists.removed': { id: number }
}

export type EventName = keyof EventMap
export const EVENT_NAMES: readonly EventName[] = [
  'downloads.updated',
  'downloads.removed',
  'notes.push',
  'music.artistProgress',
  'music.searchProgress',
  'music.recommendedProgress',
  'music.albumsLikeProgress',
  'music.songProgress',
  'music.busy',
  'settings.changed',
  'indexers.accountSaved',
  'signup.changed',
  'updates.status',
  'updates.prompt',
  'cloudflare.check',
  'grab.progress',
  'grab.albumAlternativesProgress',
  'tracks.libraryProgress',
  'lists.lines',
  'lists.changed',
  'lists.removed'
]
