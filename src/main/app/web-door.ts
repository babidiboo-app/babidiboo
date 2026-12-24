// Whether this run may contact the builds web addresses (BUILDS_WEB_URLS) at all: the update and
// recommended-sites routes (services/builds/source.ts), through a Tor exit relay as well as
// directly, and the download page link (ipc/handlers.ts). Only a packaged build may (SPEC ›
// Platforms, packages and hosting). A dev or test run, or any run with BABIDIBOO_NO_WEB_DOOR set,
// never does: it would reach the web address from the machine that runs it, which is how a home
// address once reached the hosting account. Such a run still reaches the onion addresses over Tor.

/** Why the web address is refused for this run, or null when it may be used. */
export function webDoorRefusal(packaged: boolean, env: NodeJS.ProcessEnv = process.env): string | null {
  if (!packaged) return 'not a packaged build'
  if (env.BABIDIBOO_NO_WEB_DOOR) return 'BABIDIBOO_NO_WEB_DOOR is set'
  return null
}

/**
 * Why this run may not reach the builds service at all, by any route (Tor or direct), or null when
 * it may. Only BABIDIBOO_NO_BUILDS refuses it: the e2e runs set it, as they need neither updates nor
 * recommended sites, and a Tor start would only add noise to their timings. Shipped runs never set it.
 */
export function buildsRefusal(env: NodeJS.ProcessEnv = process.env): string | null {
  return env.BABIDIBOO_NO_BUILDS ? 'BABIDIBOO_NO_BUILDS is set' : null
}
