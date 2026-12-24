import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { createTestDb } from '@test/helpers/db'
import { BUILDS_GITHUB_URL, BUILDS_ONION_URLS, BUILDS_WEB_URLS } from '@shared/builds'
import { createDoorBook, DOORS_FORMAT, kvDoorStore, onionOrigin, parseDoors, webBase, type DoorStore } from './doors'

// A throwaway key pair: the real private key never sits in the repository.
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const other = generateKeyPairSync('ed25519')

const NEW_ONION = 'http://2gzyxa5ihm7nsggfxnu52rck2vv4rvmdlkiu3zzui5du4xyclen53wid.onion'
const NEW_WEB = 'https://builds.example.org'
const GITHUB = BUILDS_GITHUB_URL
// The book is built with these test built-ins, not the shipped ones, so retiring can be tested.
const OLD_WEB = 'https://old.example.net'
const BUILTIN_WEB = [GITHUB, OLD_WEB]

function signed(payload: Record<string, unknown>, key: KeyObject = privateKey): string {
  const text = JSON.stringify({ format: DOORS_FORMAT, sequence: 1, issued: '2026-10-22', onion: [], web: [], retired: [], ...payload })
  return JSON.stringify({ signed: text, signature: sign(null, Buffer.from(text), key).toString('base64') })
}

function memoryStore(initial: string | null = null): DoorStore & { saved: string | null } {
  const store = {
    saved: initial,
    load: () => store.saved,
    save: (document: string) => void (store.saved = document)
  }
  return store
}

function book(store: DoorStore = memoryStore(), builtinOnions: readonly string[] = []) {
  const log: string[] = []
  const doors = createDoorBook({ builtinOnions, builtinWeb: BUILTIN_WEB, store, publicKey, log: (line) => void log.push(line) })
  return { doors, log }
}

describe('parseDoors', () => {
  it('returns the list when the signature verifies', () => {
    expect(parseDoors(signed({ sequence: 3, onion: [NEW_ONION], web: [NEW_WEB] }), publicKey)).toEqual({
      sequence: 3,
      issued: '2026-10-22',
      onion: [NEW_ONION],
      web: [NEW_WEB],
      retired: []
    })
  })

  it('refuses a list signed by another key', () => {
    expect(() => parseDoors(signed({ web: [NEW_WEB] }, other.privateKey), publicKey)).toThrow('bad signature')
  })

  it('refuses a tampered list', () => {
    const document = JSON.parse(signed({ web: [NEW_WEB] })) as { signed: string; signature: string }
    document.signed = document.signed.replace(NEW_WEB, 'https://evil.example.net')
    expect(() => parseDoors(JSON.stringify(document), publicKey)).toThrow('bad signature')
  })

  it('refuses malformed documents', () => {
    expect(() => parseDoors('<html>', publicKey)).toThrow('not JSON')
    expect(() => parseDoors('{"signed":1}', publicKey)).toThrow('no signed payload')
    expect(() => parseDoors(signed({ format: 'other/1', web: [NEW_WEB] }), publicKey)).toThrow('unknown format')
    expect(() => parseDoors(signed({ sequence: 0, web: [NEW_WEB] }), publicKey)).toThrow('bad sequence')
    expect(() => parseDoors(signed({}), publicKey)).toThrow('no address')
    expect(() => parseDoors(signed({ web: [NEW_WEB], retired: [NEW_WEB] }), publicKey)).toThrow('both listed and retired')
  })

  it('refuses unsupported schemes and addresses', () => {
    for (const web of ['http://builds.example.org', 'ftp://builds.example.org', 'https://builds.example.org/path#top', 'https://u:p@builds.example.org', 'https://builds.example.org?x=1']) {
      expect(() => parseDoors(signed({ web: [web] }), publicKey), web).toThrow('unsupported web address')
    }
    // v2-length onion, https onion, version byte 0x04 instead of 0x03, onion in the web list.
    for (const onion of ['http://expyuzz4wqqyqhjn.onion', NEW_ONION.replace('http:', 'https:'), NEW_ONION.replace('wid.onion', 'wie.onion'), NEW_WEB]) {
      expect(() => parseDoors(signed({ onion: [onion] }), publicKey), onion).toThrow('unsupported onion address')
    }
  })

  it('verifies the committed door list against the app key', () => {
    const list = parseDoors(readFileSync(join(__dirname, '../../../../scripts/release/doors.json'), 'utf8'))
    expect(list.web).toContain(BUILDS_GITHUB_URL)
  })
})

describe('address checks', () => {
  it('accept version-3 onions and https folder addresses without query, fragment or password', () => {
    expect(onionOrigin(NEW_ONION)).toBe(NEW_ONION)
    expect(onionOrigin(`${NEW_ONION}/`)).toBeNull()
    expect(webBase(GITHUB)).toBe(GITHUB)
    expect(webBase(`${GITHUB}/`)).toBe(GITHUB)
    expect(webBase(`${NEW_WEB}/`)).toBe(NEW_WEB)
    expect(webBase('https://builds.example.org:8443')).toBe('https://builds.example.org:8443')
    expect(webBase('not a url')).toBeNull()
    expect(webBase('http://builds.example.org')).toBeNull()
    expect(webBase(`${GITHUB}?tag=1`)).toBeNull()
    expect(webBase(`${GITHUB}#top`)).toBeNull()
    expect(webBase('https://user:pw@builds.example.org')).toBeNull()
    expect(webBase('https://builds.example.org/a//b')).toBe('https://builds.example.org/a//b')
  })
})

describe('createDoorBook', () => {
  it('ships GitHub as the only built-in address, with no built-in onion', () => {
    expect(BUILDS_WEB_URLS).toEqual([GITHUB])
    expect(BUILDS_ONION_URLS).toEqual([])
  })

  it('tries the built-in addresses alone before any list', () => {
    const { doors } = book()
    expect(doors.onions()).toEqual([])
    expect(doors.webs()).toEqual([...BUILTIN_WEB])
    expect(doors.sequence()).toBe(0)
  })

  it('puts learned addresses first and keeps the built-in ones last', () => {
    const { doors, log } = book()
    expect(doors.learn(signed({ sequence: 1, onion: [NEW_ONION], web: [NEW_WEB] }), 'a')).toBe(true)
    expect(doors.onions()).toEqual([NEW_ONION])
    expect(doors.webs()).toEqual([NEW_WEB, ...BUILTIN_WEB])
    expect(log).toEqual([`door list 1 (2026-10-22) from a verified and stored: onion ${NEW_ONION}, web ${NEW_WEB}`])
  })

  it('drops a built-in address only when a signed list retires it', () => {
    const { doors } = book(memoryStore(), [NEW_ONION])
    doors.learn(signed({ sequence: 1, web: [NEW_WEB] }), 'a')
    expect(doors.webs()).toEqual([NEW_WEB, ...BUILTIN_WEB])
    expect(doors.onions()).toEqual([NEW_ONION])
    doors.learn(signed({ sequence: 2, web: [NEW_WEB], retired: [OLD_WEB, NEW_ONION] }), 'a')
    expect(doors.webs()).toEqual([NEW_WEB, GITHUB])
    expect(doors.onions()).toEqual([])
  })

  it('ignores an older or same sequence, a bad signature and malformed lists, and logs why', () => {
    const store = memoryStore()
    const { doors, log } = book(store)
    doors.learn(signed({ sequence: 5, web: [NEW_WEB] }), 'a')
    const kept = store.saved
    expect(doors.learn(signed({ sequence: 4, web: ['https://old.example.org'] }), 'b')).toBe(false)
    expect(doors.learn(signed({ sequence: 5, web: ['https://same.example.org'] }), 'c')).toBe(false)
    expect(doors.learn(signed({ sequence: 9, web: ['https://forged.example.org'] }, other.privateKey), 'd')).toBe(false)
    expect(doors.learn('garbage', 'e')).toBe(false)
    expect(doors.learn(signed({ sequence: 9, web: ['http://plain.example.org'] }), 'f')).toBe(false)
    expect(store.saved).toBe(kept)
    expect(doors.webs()).toEqual([NEW_WEB, ...BUILTIN_WEB])
    expect(doors.sequence()).toBe(5)
    expect(log.slice(1)).toEqual([
      'door list 4 from b verified but older than 5; ignored',
      'door list 5 from c verified, already in use',
      'door list from d ignored (bad signature)',
      'door list from e ignored (not JSON)',
      'door list from f ignored (unsupported web address "http://plain.example.org")'
    ])
  })

  it('keeps the learned list across restarts, in the database', () => {
    const db = createTestDb()
    const first = book(kvDoorStore(db))
    first.doors.learn(signed({ sequence: 2, onion: [NEW_ONION], web: [NEW_WEB] }), 'a')
    const restarted = book(kvDoorStore(db))
    expect(restarted.doors.sequence()).toBe(2)
    expect(restarted.doors.onions()).toEqual([NEW_ONION])
    expect(restarted.doors.webs()).toEqual([NEW_WEB, ...BUILTIN_WEB])
    expect(restarted.log).toEqual(['door list 2 (2026-10-22) loaded'])
    // An older list fetched after the restart still loses.
    expect(restarted.doors.learn(signed({ sequence: 1, web: ['https://old.example.org'] }), 'x')).toBe(false)
  })

  it('ignores a stored list that no longer verifies and falls back to the built-in addresses', () => {
    const { doors, log } = book(memoryStore(signed({ sequence: 3, web: [NEW_WEB] }, other.privateKey)))
    expect(doors.webs()).toEqual([...BUILTIN_WEB])
    expect(doors.sequence()).toBe(0)
    expect(log).toEqual(['stored door list ignored (bad signature)'])
  })
})
