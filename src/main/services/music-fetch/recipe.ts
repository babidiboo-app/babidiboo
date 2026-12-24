// How the app talks to YouTube Music's web search, as data that can change without an app release
// (SPEC › Music › YouTube Music search updates on its own). The parts YouTube changes — the client
// name and version it expects, the search filter tokens, where each field sits in its answers —
// live in a signed recipe, not in code. A copy is bundled (data/ytmusic.json, the latest signed
// recipe when the release was made); newer ones come from the builds folder like the door list:
// `ytmusic.json`, Ed25519-signed with the door-list key, kept only when the signature checks out
// and the sequence is higher than the one in use.
//
// A recipe is data only: it can point requests at youtube.com hosts and say where to read fields,
// never run anything. A recipe that reads nothing from an answer is backed up by the bundled one
// (services/music-fetch/ytmusic.ts), so a bad recipe cannot do worse than the release did.
import type { KeyObject } from 'node:crypto'
import type { Db } from '../../db/database'
import type { BuildsSource } from '../builds/source'
import { DOORS_PUBLIC_KEY, ed25519PublicKey, verifySigned } from '../builds/doors'
import bundledDocument from './data/ytmusic.json'

/** File name of the recipe in the builds folder. */
export const RECIPE_FILE = 'ytmusic.json'

/** `format` of the signed payload. */
export const RECIPE_FORMAT = 'babidiboo-ytmusic/1'

/** Biggest recipe document read, in bytes. */
export const RECIPE_MAX_BYTES = 32 * 1024

/** The recipe is asked for again this long after the last check (same rhythm as app updates). */
export const RECIPE_EVERY_MS = 6 * 60 * 60 * 1000

/** A path into a JSON answer: object keys and array indexes. */
export type JsonPath = (string | number)[]

export interface Recipe {
  /** Strictly increasing per published recipe. */
  sequence: number
  /** Day it was signed, YYYY-MM-DD. */
  issued: string
  /** https://<*.youtube.com>/…, no trailing slash; requests go to `<endpoint>/search` and `/browse`. */
  endpoint: string
  /** Extra request headers (lower case). */
  headers: Record<string, string>
  /** `context.client` of every request; `{yesterday}` in a value becomes yesterday's YYYYMMDD. */
  client: Record<string, string>
  /** `params` of a songs-only and an albums-only search. */
  songsParams: string
  albumsParams: string
  /** Key of one result row, wherever it sits in an answer. */
  row: string
  /** Inside a row: the title's text runs, and the subtitle's ("Artist • Album • 3:08"). */
  titleRuns: JsonPath
  subtitleRuns: JsonPath
  /** Inside a run: its text. */
  runText: JsonPath
  /** Subtitle run between two parts. */
  separator: string
  /** Leading subtitle parts that name the row's kind and are dropped ("Song", "Video"). */
  kindLabels: string[]
  /** Inside a row: where the video id may be, first found wins. */
  videoId: JsonPath[]
  /** Inside a row: the music video type, and the value of an official audio track. */
  videoType: JsonPath
  officialAudio: string
  /** Inside an album search row: the album page id, and the prefix album ids start with. */
  albumId: JsonPath
  albumIdPrefix: string
  /** Inside an album page row: the track length text ("3:08"). */
  trackLength: JsonPath
}

const FORBIDDEN_HEADERS = new Set(['host', 'cookie', 'authorization', 'content-length', 'content-type', 'connection', 'transfer-encoding'])

function fail(why: string): never {
  throw new Error(why)
}

const text = (value: unknown, name: string, max = 512): string =>
  typeof value === 'string' && value.length > 0 && value.length <= max ? value : fail(`bad ${name}`)

function path(value: unknown, name: string): JsonPath {
  if (!Array.isArray(value) || value.length === 0 || value.length > 24) fail(`bad ${name}`)
  for (const key of value) {
    const ok = (typeof key === 'string' && key.length > 0 && key.length <= 128) || (Number.isSafeInteger(key) && (key as number) >= 0)
    if (!ok) fail(`bad ${name}`)
  }
  return value as JsonPath
}

function strings(value: unknown, name: string, check: (key: string) => boolean): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) fail(`bad ${name}`)
  const entries = Object.entries(value)
  if (entries.length > 16) fail(`bad ${name}`)
  const out: Record<string, string> = {}
  for (const [key, item] of entries) {
    if (!check(key)) fail(`${name} may not carry ${JSON.stringify(key)}`)
    out[key] = text(item, `${name}.${key}`)
  }
  return out
}

/** https on youtube.com or a subdomain, no credentials, query or fragment; returned without trailing slash. */
function endpoint(value: unknown): string {
  let url: URL
  try {
    url = new URL(text(value, 'endpoint'))
  } catch {
    fail('bad endpoint')
  }
  const host = url.hostname
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || url.port) fail('bad endpoint')
  if (host !== 'youtube.com' && !host.endsWith('.youtube.com')) fail('endpoint is not on youtube.com')
  return url.href.replace(/\/$/, '')
}

/** The recipe in a signed payload (already verified), or throws with the reason. */
export function recipeFromPayload(payload: Record<string, unknown>): Recipe {
  if (payload.format !== RECIPE_FORMAT) fail(`unknown format ${JSON.stringify(payload.format)}`)
  const { sequence, issued } = payload
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) fail('bad sequence')
  if (typeof issued !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(issued)) fail('bad issued date')
  const videoId = payload.videoId
  if (!Array.isArray(videoId) || videoId.length === 0 || videoId.length > 8) fail('bad videoId')
  const kindLabels = payload.kindLabels
  if (!Array.isArray(kindLabels) || kindLabels.length > 16) fail('bad kindLabels')
  return {
    sequence,
    issued,
    endpoint: endpoint(payload.endpoint),
    headers: strings(payload.headers ?? {}, 'headers', (key) => /^[a-z0-9-]+$/.test(key) && !FORBIDDEN_HEADERS.has(key) && !key.startsWith('proxy-')),
    client: strings(payload.client, 'client', (key) => /^[A-Za-z]+$/.test(key)),
    songsParams: text(payload.songsParams, 'songsParams'),
    albumsParams: text(payload.albumsParams, 'albumsParams'),
    row: text(payload.row, 'row', 128),
    titleRuns: path(payload.titleRuns, 'titleRuns'),
    subtitleRuns: path(payload.subtitleRuns, 'subtitleRuns'),
    runText: path(payload.runText, 'runText'),
    separator: text(payload.separator, 'separator', 16),
    kindLabels: kindLabels.map((label, i) => text(label, `kindLabels[${i}]`, 64)),
    videoId: videoId.map((p, i) => path(p, `videoId[${i}]`)),
    videoType: path(payload.videoType, 'videoType'),
    officialAudio: text(payload.officialAudio, 'officialAudio', 128),
    albumId: path(payload.albumId, 'albumId'),
    albumIdPrefix: text(payload.albumIdPrefix, 'albumIdPrefix', 32),
    trackLength: path(payload.trackLength, 'trackLength')
  }
}

/** The verified recipe in a recipe document, or throws with the reason (size, JSON, signature, shape). */
export function parseRecipe(document: string, publicKey: KeyObject = ed25519PublicKey(DOORS_PUBLIC_KEY)): Recipe {
  return recipeFromPayload(verifySigned(document, publicKey, RECIPE_MAX_BYTES))
}

/** The recipe this release carries (data/ytmusic.json), verified on first use. */
let bundledCache: Recipe | null = null
export function bundledRecipe(): Recipe {
  return (bundledCache ??= parseRecipe(JSON.stringify(bundledDocument)))
}

/** Where the verified recipe document is kept between runs. */
export interface RecipeStore {
  load(): string | null
  save(document: string): void
}

/** The kv row 'ytmusic'/'recipe'. */
export function kvRecipeStore(db: Db): RecipeStore {
  const read = db.prepare("SELECT value FROM kv WHERE namespace = 'ytmusic' AND key = 'recipe'")
  const write = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('ytmusic', 'recipe', ?, ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
  return {
    load: () => (read.get() as { value: string } | undefined)?.value ?? null,
    save: (document) => void write.run(document, new Date().toISOString())
  }
}

export interface RecipeBook {
  /** The recipe in use: the newest verified one, the bundled one when nothing newer was learned. */
  current(): Recipe
  /** The recipe this release carries. */
  bundled(): Recipe
  /**
   * Takes a recipe document fetched from `from`: stores it when it verifies and is newer than the
   * one in use, otherwise only logs why not. Never throws. True when the recipe in use changed.
   */
  learn(document: string, from: string): boolean
  /** Fetches the builds folder's recipe over the builds routes when a check is due. Never throws. */
  refresh(): Promise<void>
  /** Checks now, then every RECIPE_EVERY_MS. Returns a stop function. */
  start(): () => void
}

export interface RecipeBookOptions {
  store: RecipeStore
  /** Where newer recipes come from (the builds folder, over Tor first). */
  builds: BuildsSource
  publicKey?: KeyObject
  /** The bundled recipe document (tests). */
  bundledDocument?: string
  log?: (message: string) => void
  now?: () => number
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createRecipeBook(options: RecipeBookOptions): RecipeBook {
  const { store, builds } = options
  const publicKey = options.publicKey ?? ed25519PublicKey(DOORS_PUBLIC_KEY)
  const log = options.log ?? ((message: string) => console.info(`[ytmusic] ${message}`))
  const now = options.now ?? Date.now
  // The bundled copy is signed like any other: a release cannot ship a recipe the app would refuse.
  const bundled = options.bundledDocument === undefined ? bundledRecipe() : parseRecipe(options.bundledDocument, publicKey)
  let current = bundled
  const kept = store.load()
  if (kept !== null) {
    try {
      const stored = parseRecipe(kept, publicKey)
      if (stored.sequence > bundled.sequence) {
        current = stored
        log(`search recipe ${stored.sequence} (${stored.issued}) loaded`)
      }
    } catch (error) {
      log(`stored search recipe ignored (${reason(error)})`)
    }
  }
  let checkedAt = -Infinity
  let running: Promise<void> | null = null

  const book: RecipeBook = {
    current: () => current,
    bundled: () => bundled,
    learn(document, from) {
      let next: Recipe
      try {
        next = parseRecipe(document, publicKey)
      } catch (error) {
        log(`search recipe from ${from} ignored (${reason(error)})`)
        return false
      }
      if (next.sequence <= current.sequence) {
        log(`search recipe ${next.sequence} from ${from} verified, ${next.sequence === current.sequence ? 'already in use' : `older than ${current.sequence}; ignored`}`)
        return false
      }
      store.save(document)
      current = next
      log(`search recipe ${next.sequence} (${next.issued}) from ${from} verified and stored`)
      return true
    },
    refresh() {
      if (now() - checkedAt < RECIPE_EVERY_MS) return Promise.resolve()
      running ??= (async () => {
        try {
          // Checked inside the route, so a bad answer over Tor still gets the next address's copy.
          await builds.run('search recipe', async (route) => {
            const document = await route.http.text({ url: `${route.base}/${RECIPE_FILE}` })
            parseRecipe(document, publicKey)
            book.learn(document, route.base)
          })
          checkedAt = now()
        } catch (error) {
          log(`search recipe not checked (${reason(error)})`)
        } finally {
          running = null
        }
      })()
      return running
    },
    start() {
      void book.refresh()
      const timer = setInterval(() => void book.refresh(), RECIPE_EVERY_MS)
      timer.unref?.()
      return () => clearInterval(timer)
    }
  }
  return book
}
