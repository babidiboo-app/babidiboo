// The sign-up window: a site's own page beside the steps that lead to a connected account.

export const SIGNUP_SITES = ['alldebrid', 'realdebrid', 'c411'] as const
export type SignupSite = (typeof SIGNUP_SITES)[number]

/** `allow` = the site asks "let babidiboo in?"; `connect` = the user creates a key on the site, and babidiboo picks it up. */
export const SIGNUP_STEPS = ['account', 'email', 'signin', 'plan', 'allow', 'connect'] as const
export type SignupStep = (typeof SIGNUP_STEPS)[number]

/**
 * The page each step opens; null when it keeps the page already there (`email`) or gets its address
 * from the service at that moment (`allow`). A step missing here does not exist for that site.
 */
export const SIGNUP_PAGES: Record<SignupSite, Partial<Record<SignupStep, string | null>>> = {
  alldebrid: {
    account: 'https://alldebrid.com/register/',
    email: null,
    signin: 'https://alldebrid.com/login/',
    plan: 'https://alldebrid.com/offer/',
    allow: null
  },
  realdebrid: {
    plan: 'https://real-debrid.com/premium',
    allow: null
  },
  c411: {
    account: 'https://c411.org/register',
    signin: 'https://c411.org/login',
    connect: 'https://c411.org/user/integrations'
  }
}

export interface SignupPage {
  /** The address on show, without its query (it can carry a one-time code); '' before the first page. */
  url: string
  status: 'loading' | 'ready' | 'failed'
  /** Host of a page the window would not open, until the next page. */
  blocked: string | null
}

export type SignupLink =
  | { state: 'asking' }
  /** `code` is null when the page needs none. `offline`: the last look failed; it keeps looking. */
  | { state: 'waiting'; code: string | null; offline: boolean }
  /** Allowed on the site, or a new key is there; it is being checked. `offline`: the last check could not be made; it tries again. */
  | { state: 'checking'; offline: boolean }
  | { state: 'expired' }
  /** `network`: it could not be checked at all. */
  | { state: 'failed'; reason: 'network' | 'refused' | 'noPlan' }
  | { state: 'connected' }

export interface SignupView {
  site: SignupSite
  step: SignupStep
  page: SignupPage
  /** Only in the `allow` step, and in `connect` once a new key is there. */
  link: SignupLink | null
}
