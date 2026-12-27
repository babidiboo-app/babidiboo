// App-level facts and the updater status.

export interface AppInfo {
  name: string
  version: string
  platform: string
  arch: string
  packaged: boolean
}

/**
 * What the updater is doing (SPEC › Platforms, packages and hosting › Updates, per-format table).
 * Settings › Version and updates shows each state in plain words. Windows and AppImage download and
 * install without asking; everywhere else the update windows (UpdatePrompt) ask first.
 */
export type UpdateStatus =
  /** Nothing checked yet in this run. */
  | { state: 'idle' }
  /** This copy cannot replace itself (run from source, or not installed from one of our packages): new versions come from the download page. */
  | { state: 'unsupported' }
  | { state: 'checking' }
  /** Checked: nothing newer than the running version. */
  | { state: 'upToDate' }
  /** A newer version exists and waits for "Download update" (deb/rpm/pacman, macOS). */
  | { state: 'available'; version: string }
  | { state: 'downloading'; version: string; progress: number }
  /**
   * Downloaded. Install restarts into it (deb/rpm/pacman: the computer asks for its password first).
   * Windows and AppImage also install it when the app quits. `installFailed`: the last try did not
   * install (password refused, no password window); the update stays ready. `waitsForDownloads`: the last
   * try was refused because something is downloading; cleared, and the update offered again, once that is over.
   */
  | { state: 'ready'; version: string; needsPassword: boolean; installFailed?: boolean; waitsForDownloads?: boolean }
  /** A newer version exists but this copy cannot install it itself (macOS: not in a folder it can write, such as Applications). */
  | { state: 'manual'; version: string }
  | { state: 'failed'; message: string }

/**
 * An update window to show. 'available': "A new version is available" with Download
 * update; 'ready': "Update ready" with Install now; 'manual': the new version must be downloaded by hand.
 * Each also offers "Remind me later" and "Ignore this update".
 */
export interface UpdatePrompt {
  kind: 'available' | 'ready' | 'manual'
  version: string
  /** 'ready' on deb/rpm/pacman: installing asks for the computer password. */
  needsPassword: boolean
}

export interface DebridCheck {
  ok: boolean
  /** Present when ok. */
  username?: string
  /** YYYY-MM-DD or null (lifetime). Present when ok. */
  premiumUntil?: string | null
  /** Present when not ok: 'badKey' = "That key did not work. Try again." */
  reason?: 'badKey' | 'expired' | 'network'
}
