// Settings persistence (real, built in the skeleton). Each top-level Settings key is one row of
// the `settings` table holding that subtree as JSON; reads merge stored values over defaults, so
// a setting added later simply starts at its default.
import nodePath, { type PlatformPath } from 'node:path'
import { AppError } from '@shared/errors'
import { defaultSettings, languageRequestProblem, SECRET_NAMES, type SecretName, type Settings, type SettingsPatch } from '@shared/types'
import { transaction, type Db } from '../../db/database'
import type { EventBus } from '../../app/events'
import { isAbsolutePath } from '../../app/paths'
import type { SecretStore } from './secrets'

/** What renews a Real-Debrid key that came from its sign-in page: credentials bound to the user. */
export interface DebridRenewal {
  clientId: string
  clientSecret: string
  refreshToken: string
  /** Epoch ms the stored key ends at. */
  expiresAt: number
}

/** Not a SecretName: the renderer cannot name it, not even to ask whether it is set. */
const DEBRID_RENEWAL = 'debridRenewal'

export interface SettingsService {
  get(): Settings
  /** Deep-merges the patch (arrays replace), saves, emits settings.changed, returns the result. */
  update(patch: SettingsPatch): Settings
  setupDone(): boolean
  /** Saves the wizard's answers and marks setup done in one transaction. */
  completeSetup(patch: SettingsPatch): Settings
  /** A debridKey set here is one the user typed (or null, disconnected): what renewed the last one goes. */
  setSecret(name: SecretName, value: string | null): void
  /** Main-only: stores a checked key with what renews it (null = nothing does). */
  setDebridKey(key: string, renewal: DebridRenewal | null): void
  /** Main-only: what renews the stored key, or null. */
  debridRenewal(): DebridRenewal | null
  secretsSet(): Record<SecretName, boolean>
  /** Main-only: the stored key for an outside service. Never sent to the renderer. */
  secret(name: SecretName): string | null
  /** Main-only: a site's login/API-key fields as JSON, stored as secret "site:<definitionId>". */
  siteSecret(definitionId: string): string | null
  /** null removes it. */
  setSiteSecret(definitionId: string, value: string | null): void
}

export interface SettingsDeps {
  db: Db
  events: EventBus
  secrets: SecretStore
  defaults: Settings
  /** The running system's path module; tests pass path.win32 / path.posix. */
  pathApi?: PlatformPath
}

const FOLDER_KINDS = ['movies', 'tv', 'music', 'books'] as const

/**
 * Stored folders that are not absolute paths of this system (a "/mnt/videos" copied onto
 * Windows, a "C:\Users\me" onto Linux) are dropped, so the platform default shows through.
 */
function ownFolders(stored: Plain, pathApi: PlatformPath): Plain {
  const out: Plain = {}
  for (const kind of FOLDER_KINDS) {
    const value = stored[kind]
    if (typeof value === 'string' && isAbsolutePath(value, pathApi)) out[kind] = value
  }
  return out
}

/** A folder the user picks or types must be absolute here; it is stored the way this system writes it. */
function cleanFolders(patch: SettingsPatch, pathApi: PlatformPath): SettingsPatch {
  if (!patch.folders) return patch
  const folders = { ...patch.folders }
  for (const kind of FOLDER_KINDS) {
    const value = folders[kind]
    if (value === undefined) continue
    if (!isAbsolutePath(value, pathApi)) throw new AppError('INVALID_REQUEST', `The ${kind} folder must be a full path on this computer`)
    folders[kind] = pathApi.resolve(value)
  }
  return { ...patch, folders }
}

type Plain = Record<string, unknown>
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Deep merge over `base`; keys `base` does not have (settings removed in a later version) are dropped. */
function merge<T>(base: T, patch: unknown): T {
  if (!isPlain(base) || !isPlain(patch)) return (patch === undefined ? base : patch) as T
  const out: Plain = { ...base }
  for (const [key, value] of Object.entries(patch)) if (value !== undefined && key in base) out[key] = merge(out[key], value)
  return out as T
}

/** Cross-field rules a schema cannot express. Throws INVALID_REQUEST. */
function check(settings: Settings): Settings {
  const { rank, allowLossless } = settings.quality.music
  if (new Set(rank).size !== rank.length) throw new AppError('INVALID_REQUEST', 'Music sources are listed twice')
  if (rank.includes('flac') && !allowLossless)
    throw new AppError('INVALID_REQUEST', 'FLAC can only be ranked when lossless music is allowed')
  const languages = languageRequestProblem(settings.languages)
  if (languages) throw new AppError('INVALID_REQUEST', `Languages: ${languages}`)
  return settings
}

export function createSettingsService({ db, events, secrets, defaults, pathApi = nodePath }: SettingsDeps): SettingsService {
  const readAll = db.prepare('SELECT key, value FROM settings')
  const write = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value')
  const readKv = db.prepare("SELECT value FROM kv WHERE namespace = 'setup' AND key = 'done'")
  const writeKv = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('setup', 'done', 'true', ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )

  function get(): Settings {
    const stored: Plain = {}
    for (const row of readAll.all() as { key: string; value: string }[]) {
      // Keys removed from Settings in a later version are ignored, never resurrected.
      if (row.key in defaults) stored[row.key] = JSON.parse(row.value)
    }
    if (isPlain(stored.folders)) stored.folders = ownFolders(stored.folders, pathApi)
    return merge(defaults, stored)
  }

  function save(patch: SettingsPatch): Settings {
    const clean = cleanFolders(patch, pathApi)
    const held = get()
    const next = check(merge(held, clean))
    // A key only opens the service it was checked with.
    if (next.debrid.service !== held.debrid.service && !clean.debrid?.account) {
      next.debrid.account = null
      secrets.set('debridKey', null)
      secrets.set(DEBRID_RENEWAL, null)
    }
    for (const key of Object.keys(clean) as (keyof Settings)[]) {
      if (!(key in defaults)) throw new AppError('INVALID_REQUEST', `Unknown setting: ${key}`)
      write.run(key, JSON.stringify(next[key]))
    }
    return next
  }

  function setDebridKey(key: string | null, renewal: DebridRenewal | null): void {
    transaction(db, () => {
      secrets.set('debridKey', key)
      secrets.set(DEBRID_RENEWAL, renewal && JSON.stringify(renewal))
    })
  }

  return {
    get,
    update(patch) {
      const next = transaction(db, () => save(patch))
      events.emit('settings.changed', next)
      return next
    },
    setupDone: () => readKv.get() !== undefined,
    completeSetup(patch) {
      const next = transaction(db, () => {
        // Nothing is downloaded yet, so there is no earlier library to tidy.
        const saved = save({ ...patch, tracksLibraryOffered: true })
        writeKv.run(new Date().toISOString())
        return saved
      })
      events.emit('settings.changed', next)
      return next
    },
    setSecret: (name, value) => (name === 'debridKey' ? setDebridKey(value, null) : secrets.set(name, value)),
    setDebridKey,
    debridRenewal() {
      const stored = secrets.get(DEBRID_RENEWAL)
      return stored ? (JSON.parse(stored) as DebridRenewal) : null
    },
    secretsSet: () => Object.fromEntries(SECRET_NAMES.map((n) => [n, secrets.has(n)])) as Record<SecretName, boolean>,
    secret: (name) => secrets.get(name),
    siteSecret: (definitionId) => secrets.get(`site:${definitionId}`),
    setSiteSecret: (definitionId, value) => secrets.set(`site:${definitionId}`, value)
  }
}

/** Default folders follow the OS; the language is always English on first start, whatever the OS locale says. */
export function platformDefaults(paths: { videos: string; music: string; documents: string }, pathApi: PlatformPath = nodePath): Settings {
  return defaultSettings({
    movies: pathApi.join(paths.videos, 'Movies'),
    tv: pathApi.join(paths.videos, 'TV Shows'),
    music: pathApi.normalize(paths.music),
    books: pathApi.join(paths.documents, 'Books')
  })
}
