// The picker's catalogue: what Prowlarr's index says about each torrent site, reduced to what a
// person needs to choose (name, what it carries, language, whether it needs an account).
import type { CatalogEntry, CredentialField, SiteMedia } from '@shared/types'
import { categoryRoot, rootServes } from './cardigann/execute'
import { EXT_ENTRY } from './ext'
import { KNABEN_ENTRY } from './knaben'

/** What the Prowlarr index says about one site. */
export interface IndexEntry {
  id: string
  file?: string
  name: string
  description?: string
  type: string
  language: string
  protocol?: string
  implementation?: string
  sha?: string
  settings?: { name: string; type: string; label?: string }[]
  /** The index carries the login block cut down to what it needs; a captcha there means a person must solve it. */
  login?: { captcha?: unknown }
  links?: string[]
  caps?: { categorymappings?: { cat?: string }[]; categories?: Record<string, string> }
}

const PLAIN_LABELS: Record<string, string> = {
  username: 'Login',
  user: 'Login',
  password: 'Password',
  pass: 'Password',
  apikey: 'API key',
  cookie: 'Cookie',
  passkey: 'Passkey',
  '2facode': '2FA code',
  '2fa_code': '2FA code',
  useragent: 'Browser user agent',
  pin: 'PIN'
}

/** Fields that may stay empty when adding a site. */
const OPTIONAL_FIELDS: Record<string, true> = { '2facode': true, '2fa_code': true, useragent: true, pin: true }

/** The fields a person types for a site: its text and password settings, with plain labels. */
export function credentialFields(settings: { name: string; type: string; label?: string }[] | undefined): CredentialField[] {
  return (settings ?? [])
    .filter((s) => s.type === 'text' || s.type === 'password')
    .map((s) => ({
      name: s.name,
      label: PLAIN_LABELS[s.name] ?? s.label ?? s.name,
      kind: s.type === 'password' ? 'password' : 'text',
      ...(OPTIONAL_FIELDS[s.name] ? { optional: true } : {})
    }))
}

/** What a site carries, from its category names ("Movies/HD", "TV/Anime", "Audio/Lossless"). */
export function mediaOf(caps: IndexEntry['caps']): SiteMedia[] {
  const names = [...(caps?.categorymappings ?? []).map((m) => m.cat ?? ''), ...Object.values(caps?.categories ?? {})]
  const roots = names.map((cat) => categoryRoot(cat))
  return (['movie', 'tv', 'music', 'book'] as const).filter((m) => roots.some((root) => rootServes(root, m)))
}

/** True when every address needs I2P or Tor, which this app does not speak. */
const onlyDarkNet = (links: string[] | undefined): boolean => !!links && links.length > 0 && links.every((l) => /\.(i2p|onion)(\/|:|$)/i.test(l))

/**
 * The sites a person may pick: Prowlarr's torrent sites minus the ones babidiboo cannot use.
 * Hidden: sites that ask for a captcha at login (nobody is there to solve it), sites reachable only
 * through I2P or Tor, and sites that carry no movies, TV, music or books (adult, software, … : a
 * search here would never ask them).
 */
export function catalogFromIndex(entries: IndexEntry[]): CatalogEntry[] {
  const own = entries
    .filter((e) => e.protocol === 'torrent' && e.implementation === 'cardigann' && !e.login?.captcha && !onlyDarkNet(e.links))
    .flatMap((e) => {
      const media = mediaOf(e.caps)
      if (media.length === 0) return []
      const privacy = e.type === 'private' || e.type === 'semi-private' ? e.type : 'public'
      return [
        {
          id: e.id,
          name: e.name,
          description: e.description ?? '',
          language: e.language,
          privacy,
          media,
          fields: privacy === 'public' ? [] : credentialFields(e.settings)
        } satisfies CatalogEntry
      ]
    })
  return [...own, KNABEN_ENTRY, EXT_ENTRY].sort((a, b) => a.name.localeCompare(b.name))
}
