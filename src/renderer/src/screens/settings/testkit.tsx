// Test helpers for the Settings and setup screens: a stand-in for main behind window.babi that
// keeps real state (settings, secrets, accounts) and records every call. Not shipped.
import { act, render } from '@testing-library/react'
import type { ReactElement } from 'react'
import { I18nextProvider } from 'react-i18next'
import { vi } from 'vitest'
import type { Method } from '@shared/ipc/contract'
import type { EventMap, EventName } from '@shared/ipc/events'
import { AppError, isAppError } from '@shared/errors'
import {
  defaultSettings,
  type CatalogEntry,
  type DebridCheck,
  type DebridServiceId,
  type IndexerAccount,
  type LibraryFile,
  type RecommendedSites,
  type SecretName,
  type Settings,
  type SettingsPatch,
  type UpdatePrompt,
  type UpdateStatus,
  type ZlibraryStatus
} from '@shared/types'
import { NavProvider } from '../../app/nav'
import { createI18n } from '../../lib/i18n'
import { applyPatch } from './patch'

type Listener = (payload: never) => void

export const FRENCH_TRACKER = {
  id: 'c411',
  name: 'C411',
  help: 'c411',
  fields: [
    { name: 'username', label: 'Login', kind: 'text' as const },
    { name: 'password', label: 'Password', kind: 'password' as const }
  ]
}

export const RECOMMENDED: RecommendedSites = {
  sites: [
    { id: '1337x', name: '1337x', music: true, video: true },
    { id: 'knaben', name: 'Knaben', music: true, video: true }
  ],
  languages: [{ language: 'fr', trackers: [FRENCH_TRACKER] }],
  contents: [{ kind: 'anime', sites: [{ id: 'nyaasi', name: 'Nyaa' }] }]
}

const open = (id: string, name: string, media: CatalogEntry['media'], language = 'en-US'): CatalogEntry => ({
  id,
  name,
  description: `${name} is a site`,
  language,
  privacy: 'public',
  media,
  fields: []
})

/** What the picker lists in tests: two recommended open sites, two other open sites, two that need an account. */
export const CATALOG: CatalogEntry[] = [
  open('1337x', '1337x', ['movie', 'tv', 'music']),
  open('knaben', 'Knaben', ['movie', 'tv', 'music']),
  open('alpha', 'Alpha Movies', ['movie']),
  open('tunes', 'Tunes Hub', ['music'], 'de-DE'),
  { ...open('c411', 'C411', ['movie', 'tv'], 'fr-FR'), privacy: 'private', fields: FRENCH_TRACKER.fields },
  { ...open('vault', 'Vault', ['movie', 'tv', 'music']), privacy: 'private', fields: [{ name: 'apikey', label: 'API key', kind: 'text' }] },
  open('nyaasi', 'Nyaa.si', ['movie', 'tv', 'music'], 'en-US')
]

export class FakeMain {
  settings: Settings = defaultSettings({ movies: '/m', tv: '/t', music: '/mu', books: '/b' })
  secrets: Record<SecretName, boolean> = { debridKey: false, tmdbKey: false, fanartKey: false }
  accounts: IndexerAccount[] = []
  recommended: RecommendedSites = RECOMMENDED
  catalog: CatalogEntry[] = CATALOG
  /** Sites whose login check fails (the site refuses what was typed) until removed. */
  refusing = new Set<string>()
  setupDone = false
  calls: Array<{ method: string; payload: unknown }> = []
  /** Methods that answer with an error (the code given) until removed. */
  failing = new Map<string, string>()
  /** What debrid.checkKey says for a given key. */
  checkKey = (_service: DebridServiceId, apiKey: string): DebridCheck =>
    apiKey === 'good' ? { ok: true, username: 'ada', premiumUntil: '2099-03-03' } : { ok: false, reason: 'badKey' }
  pickedFolder: string | null = '/picked'
  zlibrary: ZlibraryStatus = { loggedIn: false }
  /** What updates.status answers; the running version is always 0.1.1. */
  updateStatus: UpdateStatus = { state: 'idle' }
  /** What updates.prompt answers (the update window waiting when the screen loads). */
  updatePrompt: UpdatePrompt | null = null
  /** What tracks.library finds among the films and episodes downloaded before. */
  library: LibraryFile[] = []
  private listeners = new Map<string, Set<Listener>>()

  constructor() {
    window.babi = {
      call: vi.fn(async (method: Method, payload: unknown) => {
        this.calls.push({ method, payload })
        const code = this.failing.get(method)
        if (code !== undefined) return { ok: false, error: { code, message: 'boom' } }
        try {
          return { ok: true, value: this.answer(method, payload as never) }
        } catch (error) {
          if (isAppError(error)) return { ok: false, error: error.toPayload() }
          throw error
        }
      }) as never,
      on: ((event: string, listener: Listener) => {
        const set = this.listeners.get(event) ?? new Set()
        set.add(listener)
        this.listeners.set(event, set)
        return () => set.delete(listener)
      }) as never
    }
  }

  callsTo(method: string): unknown[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.payload)
  }

  emit<E extends EventName>(event: E, payload: EventMap[E]) {
    act(() => {
      for (const l of this.listeners.get(event) ?? []) (l as (p: EventMap[E]) => void)(payload)
    })
  }

  private answer(method: Method, payload: Record<string, unknown>): unknown {
    switch (method) {
      case 'app.info':
        return { name: 'babidiboo', version: '0.1.1', platform: 'linux', arch: 'x64', packaged: true }
      case 'updates.status':
        return this.updateStatus
      case 'updates.prompt':
        return this.updatePrompt
      case 'settings.get':
        return this.settings
      case 'settings.update':
      case 'setup.complete':
        this.settings = applyPatch(this.settings, payload.patch as SettingsPatch)
        this.setupDone = this.setupDone || method === 'setup.complete'
        return this.settings
      case 'setup.state':
        return { done: this.setupDone }
      case 'settings.pickFolder':
        return this.pickedFolder
      case 'settings.secretsSet':
        return this.secrets
      case 'settings.setSecret':
        this.secrets[payload.name as SecretName] = payload.value !== null
        return undefined
      case 'debrid.checkKey': {
        const result = this.checkKey(payload.service as DebridServiceId, payload.apiKey as string)
        if (result.ok) this.secrets.debridKey = true
        return result
      }
      case 'zlibrary.status':
        return this.zlibrary
      case 'zlibrary.login':
        if (payload.password !== 'good') return { ok: false, reason: 'wrongLogin' }
        this.zlibrary = { loggedIn: true, email: payload.email as string, perDay: 10, today: 3 }
        return { ok: true, status: this.zlibrary }
      case 'zlibrary.logout':
        this.zlibrary = { loggedIn: false }
        return undefined
      case 'indexers.recommended':
        return this.recommended
      case 'indexers.accounts':
        return this.accounts
      case 'indexers.catalog':
        return this.catalog
      case 'indexers.saveAccount': {
        const entry = this.catalog.find((e) => e.id === payload.definitionId)
        if (!entry) throw new AppError('INVALID_REQUEST', 'Unknown site')
        if (entry.privacy !== 'public' && this.refusing.has(entry.id)) throw new AppError('FORBIDDEN', 'refused')
        const account: IndexerAccount = {
          id: Math.max(0, ...this.accounts.map((a) => a.id)) + 1,
          definitionId: entry.id,
          name: entry.name,
          enabled: payload.enabled as boolean,
          private: entry.privacy !== 'public'
        }
        this.accounts = [...this.accounts.filter((a) => a.definitionId !== account.definitionId), account]
        return account
      }
      case 'indexers.removeAccount':
        this.accounts = this.accounts.filter((a) => a.id !== payload.id)
        return undefined
      case 'tracks.library':
        return this.library
      case 'tracks.tidyLibrary': {
        const total = (payload.itemIds as number[]).length
        return { done: total, total, failed: 0 }
      }
      default:
        return undefined
    }
  }
}

/** English text for a key, so tests find controls without pinning wording. */
const english = createI18n('en')
export const tr = (ns: string, key: string, options: Record<string, unknown> = {}): string => english.t(`${ns}:${key}`, options) as string

/** English, inside the router (on Settings), as the app renders a screen. */
export function renderEn(ui: ReactElement) {
  return render(
    <I18nextProvider i18n={createI18n('en')}>
      <NavProvider initial="settings">{ui}</NavProvider>
    </I18nextProvider>
  )
}
