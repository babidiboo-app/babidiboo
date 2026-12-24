// Where the app fetches the project's own files: app updates, the recommended-sites file, the door
// list and the YouTube Music search recipe (SPEC › Platforms, packages and hosting). Every address
// serves the same flat set of files (layout in SPEC), so any file host works: the assets of the
// newest GitHub release, or a plain folder. Web addresses are tried first through a Tor exit, then
// any onion address over Tor, then the web addresses directly (services/builds/source.ts).

/** The assets of the newest release on the public repository, no trailing slash. */
export const BUILDS_GITHUB_URL = 'https://github.com/babidiboo-app/babidiboo/releases/latest/download'

/**
 * Built-in Tor onion addresses (v3, `http://<56 chars>.onion`), no trailing slash: none. A signed
 * door list can still add some (services/builds/doors.ts).
 */
export const BUILDS_ONION_URLS: readonly string[] = []

/** Web addresses of the same files, in the order to try, no trailing slash. */
export const BUILDS_WEB_URLS: readonly string[] = [BUILDS_GITHUB_URL]

/**
 * Hosts a builds web address may send a download on to (GitHub serves release assets from its own
 * file hosts). Tor reaches them through an exit relay like the web addresses themselves.
 */
export const BUILDS_REDIRECT_HOSTS: readonly string[] = ['objects.githubusercontent.com', 'release-assets.githubusercontent.com']

/**
 * The public releases page: Settings links there when this copy cannot install a new version itself,
 * and for the ffmpeg source (a release asset). Main opens it only from a packaged build (BUILDS_HOST,
 * src/main/app/platform.ts).
 */
export function downloadPageUrl(): string {
  return 'https://github.com/babidiboo-app/babidiboo/releases'
}
