// Telling a Cloudflare "checking your browser" page from a real answer. Pure functions over what
// an HTTP answer or a loaded page contains.

// "challenge-platform" alone is not a marker: Cloudflare also injects that script into normal pages it let through.
const CHALLENGE_PAGE = /<title>\s*Just a moment\.\.\.\s*<\/title>|_cf_chl_opt|id="challenge-form"|cf-turnstile|<title>\s*Attention Required! \| Cloudflare\s*<\/title>/i

/** True when the markup is a Cloudflare check page (shown while the check runs or when it blocks us). */
export const looksLikeChallengePage = (html: string): boolean => CHALLENGE_PAGE.test(html)

/**
 * True when an HTTP answer is Cloudflare asking for a check. The `cf-mitigated: challenge` header
 * is definitive; otherwise a 403/503 whose body is the check page. A 200 that merely mentions
 * Cloudflare (a site's own text, an embedded widget) is not a challenge.
 */
export function isCloudflareChallenge(status: number, headers: Record<string, string>, body: string): boolean {
  if ((headers['cf-mitigated'] ?? '').toLowerCase() === 'challenge') return true
  return (status === 403 || status === 503) && looksLikeChallengePage(body)
}

export type ChallengeKind = 'interactive' | 'managed' | 'non-interactive'

/**
 * Which kind of check the page runs (Cloudflare's cType), or null when it does not say.
 * "non-interactive" is a spinner nobody can click: a real browser passes it alone.
 * "managed" may show a "verify you are human" box; "interactive" always does.
 */
export function challengeKind(html: string): ChallengeKind | null {
  const kind = /cType\s*:\s*['"]([a-z-]+)['"]/i.exec(html)?.[1]?.toLowerCase()
  return kind === 'interactive' || kind === 'managed' || kind === 'non-interactive' ? kind : null
}

/**
 * True when the check page offers a person something to do: a check that may show a "verify you
 * are human" box, or a Turnstile widget. A page with neither (a spinner, a block page, or a check
 * whose script never started) stays as it is however long a person looks at it.
 */
export function personCanAnswer(kind: ChallengeKind | null, html: string): boolean {
  return kind === 'interactive' || kind === 'managed' || /cf-turnstile/i.test(html)
}
