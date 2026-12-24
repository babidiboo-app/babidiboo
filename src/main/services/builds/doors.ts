// The signed door list (SPEC › Platforms, packages and hosting › Door list): how an installed copy
// learns new addresses for the builds folder without a release that already knows them. Either door
// serves `doors.json`; the app reads it whenever it talks to a door (services/builds/source.ts),
// checks the Ed25519 signature against DOORS_PUBLIC_KEY and that the sequence is newer than the one
// it keeps, then stores it (kv 'doors'/'list', re-checked on every start).
//
// Signed by scripts/release/sign-doors.mjs with a key that sits on no door, in no repository and on
// no server. Unsigned, a hostile or seized door could point every copy elsewhere for good.
//
// Route order: learned onions, then BUILDS_ONION_URLS; learned web addresses, then BUILDS_WEB_URLS.
// A built-in address is dropped only when a signed list names it under `retired`: a list that just
// leaves it out keeps it as the last resort, because an unreachable fallback costs one failed try,
// while a retired one may be a door that fell into someone else's hands (it would serve the update
// feed), so only an explicit, signed retirement removes it.
import { createPublicKey, verify, type KeyObject } from 'node:crypto'
import type { Db } from '../../db/database'

/** File name of the door list in the builds folder. */
export const DOORS_FILE = 'doors.json'

/** Ed25519 public key (raw 32 bytes, base64) whose private half signs the door list. */
export const DOORS_PUBLIC_KEY = 'EjRy3a+kJxOTn43L3jnlGLUnfqTtxngIYeAj8S1QhW4='

/** `format` of the signed payload. */
export const DOORS_FORMAT = 'babidiboo-doors/1'

/** Most addresses of each kind a list may carry. */
const MAX_ADDRESSES = 8
/** Biggest door list read, in bytes. */
export const DOORS_MAX_BYTES = 16 * 1024

export interface DoorList {
  /** Strictly increasing per published list. */
  sequence: number
  /** Day the list was signed, YYYY-MM-DD. */
  issued: string
  /** v3 onion addresses (`http://<56 chars>.onion`), in the order to try. */
  onion: string[]
  /** https base addresses (webBase), in the order to try. */
  web: string[]
  /** Addresses (onion or web) to stop using, built-in ones included. */
  retired: string[]
}

/** Raw 32-byte Ed25519 key (base64) → a key node:crypto verifies with. */
export function ed25519PublicKey(raw: string): KeyObject {
  const bytes = Buffer.from(raw, 'base64')
  if (bytes.length !== 32) throw new Error('an Ed25519 public key is 32 bytes')
  return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: bytes.toString('base64url') }, format: 'jwk' })
}

const BASE32 = 'abcdefghijklmnopqrstuvwxyz234567'

function base32Decode(text: string): Buffer {
  let bits = 0
  let value = 0
  const out: number[] = []
  for (const char of text) {
    value = (value << 5) | BASE32.indexOf(char)
    bits += 5
    if (bits >= 8) {
      bits -= 8
      out.push((value >> bits) & 0xff)
    }
  }
  return Buffer.from(out)
}

/**
 * `http://<v3 onion>` with nothing after the host, or null: 56 base32 characters (32-byte key,
 * 2-byte checksum, version byte) ending in version 0x03 (rend-spec-v3). The checksum itself is
 * SHA3-256, which Electron's crypto lacks; scripts/release/sign-doors.mjs checks it before signing.
 */
export function onionOrigin(address: string): string | null {
  const match = /^http:\/\/([a-z2-7]{56})\.onion$/.exec(address)
  return match && base32Decode(match[1]!)[34] === 3 ? address : null
}

/**
 * `https://host[:port][/path]` with no query, fragment or credentials, written as the URL parser
 * writes it and without a trailing slash, or null. Files are asked for at `<base>/<name>`, so a path
 * names a folder (GitHub's `/<owner>/<repo>/releases/latest/download`).
 */
export function webBase(address: string): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || address.includes('?') || address.includes('#')) return null
  const base = url.href.replace(/\/$/, '')
  return base === address.replace(/\/$/, '') ? base : null
}

function fail(why: string): never {
  throw new Error(why)
}

function addresses(value: unknown, kind: string, check: (address: string) => string | null): string[] {
  if (!Array.isArray(value)) fail(`${kind} is not a list`)
  if (value.length > MAX_ADDRESSES) fail(`more than ${MAX_ADDRESSES} ${kind} addresses`)
  const out: string[] = []
  for (const item of value) {
    const address = typeof item === 'string' ? check(item) : null
    if (!address) fail(`unsupported ${kind} address ${JSON.stringify(item)}`)
    if (!out.includes(address)) out.push(address)
  }
  return out
}

/**
 * The payload of a signed project file (`{ signed, signature }`: the door list, the YouTube Music
 * search recipe), or throws with the reason: too big, not JSON, bad signature. Each payload names
 * its `format`, so one kind of file can never be passed off as the other.
 */
export function verifySigned(document: string, publicKey: KeyObject, maxBytes: number): Record<string, unknown> {
  if (document.length > maxBytes) fail('too big')
  let outer: unknown
  try {
    outer = JSON.parse(document)
  } catch {
    fail('not JSON')
  }
  const { signed, signature } = (outer ?? {}) as { signed?: unknown; signature?: unknown }
  if (typeof signed !== 'string' || typeof signature !== 'string') fail('no signed payload')
  const sig = Buffer.from(signature, 'base64')
  if (sig.length !== 64 || !verify(null, Buffer.from(signed, 'utf8'), publicKey, sig)) fail('bad signature')
  let payload: unknown
  try {
    payload = JSON.parse(signed)
  } catch {
    fail('signed payload is not JSON')
  }
  if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) fail('signed payload is not an object')
  return payload as Record<string, unknown>
}

/**
 * The verified list in a door list document, or throws with the reason: not JSON, bad signature,
 * wrong format, or an address that is not a v3 onion / https base address.
 */
export function parseDoors(document: string, publicKey: KeyObject = ed25519PublicKey(DOORS_PUBLIC_KEY)): DoorList {
  const payload = verifySigned(document, publicKey, DOORS_MAX_BYTES)
  if (payload.format !== DOORS_FORMAT) fail(`unknown format ${JSON.stringify(payload.format)}`)
  const { sequence, issued } = payload
  if (typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1) fail('bad sequence')
  if (typeof issued !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(issued)) fail('bad issued date')
  const onion = addresses(payload.onion, 'onion', onionOrigin)
  const web = addresses(payload.web, 'web', webBase)
  const retired = addresses(payload.retired ?? [], 'retired', (a) => onionOrigin(a) ?? webBase(a))
  if (onion.length + web.length === 0) fail('no address')
  if ([...onion, ...web].some((a) => retired.includes(a))) fail('an address is both listed and retired')
  return { sequence, issued, onion, web, retired }
}

/** Where the verified door list document is kept between runs. */
export interface DoorStore {
  load(): string | null
  save(document: string): void
}

/** The kv row 'doors'/'list'. */
export function kvDoorStore(db: Db): DoorStore {
  const read = db.prepare("SELECT value FROM kv WHERE namespace = 'doors' AND key = 'list'")
  const write = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('doors', 'list', ?, ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
  return {
    load: () => (read.get() as { value: string } | undefined)?.value ?? null,
    save: (document) => void write.run(document, new Date().toISOString())
  }
}

export interface DoorBook {
  /** Onion addresses to try, in order: learned, then built-in unless retired. */
  onions(): string[]
  /** Web addresses to try, in order: learned, then built-in unless retired. */
  webs(): string[]
  /** Sequence of the list in use, 0 for none. */
  sequence(): number
  /**
   * Takes a door list document fetched from `from`: stores it when it verifies and is newer,
   * otherwise only logs why not. Never throws. True when the list in use changed.
   */
  learn(document: string, from: string): boolean
}

export interface DoorBookOptions {
  /** In the order to try, like builtinWeb. */
  builtinOnions: readonly string[]
  /** In the order to try. */
  builtinWeb: readonly string[]
  store: DoorStore
  publicKey?: KeyObject
  log?: (message: string) => void
}

const reason = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export function createDoorBook(options: DoorBookOptions): DoorBook {
  const { builtinOnions, builtinWeb, store } = options
  const publicKey = options.publicKey ?? ed25519PublicKey(DOORS_PUBLIC_KEY)
  const log = options.log ?? ((message: string) => console.info(`[builds] ${message}`))
  let list: DoorList | null = null
  const kept = store.load()
  if (kept !== null) {
    try {
      list = parseDoors(kept, publicKey)
      log(`door list ${list.sequence} (${list.issued}) loaded`)
    } catch (error) {
      log(`stored door list ignored (${reason(error)})`)
    }
  }

  const ordered = (learned: string[], builtin: readonly string[]): string[] => {
    const out = [...learned]
    for (const address of builtin) if (address && !out.includes(address) && !list?.retired.includes(address)) out.push(address)
    return out
  }

  return {
    onions: () => ordered(list?.onion ?? [], builtinOnions),
    webs: () => ordered(list?.web ?? [], builtinWeb),
    sequence: () => list?.sequence ?? 0,
    learn(document, from) {
      let next: DoorList
      try {
        next = parseDoors(document, publicKey)
      } catch (error) {
        log(`door list from ${from} ignored (${reason(error)})`)
        return false
      }
      const current = list?.sequence ?? 0
      if (next.sequence < current) {
        log(`door list ${next.sequence} from ${from} verified but older than ${current}; ignored`)
        return false
      }
      if (next.sequence === current) {
        log(`door list ${next.sequence} from ${from} verified, already in use`)
        return false
      }
      store.save(document)
      list = next
      log(`door list ${next.sequence} (${next.issued}) from ${from} verified and stored: onion ${next.onion.join(' ') || '-'}, web ${next.web.join(' ') || '-'}${next.retired.length ? `, retired ${next.retired.join(' ')}` : ''}`)
      return true
    }
  }
}
