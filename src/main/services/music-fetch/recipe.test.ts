import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import type { BuildsRoute, BuildsSource } from '../builds/source'
import { RECIPE_EVERY_MS, RECIPE_FORMAT, bundledRecipe, createRecipeBook, parseRecipe, type RecipeStore } from './recipe'
import bundledDocument from './data/ytmusic.json'

/** The readable recipe the release bundles, without format/sequence/issued. */
const { format: _f, sequence: _s, issued: _i, ...base } = JSON.parse(bundledDocument.signed) as Record<string, unknown>

const keys = generateKeyPairSync('ed25519')

function signed(fields: Record<string, unknown>, key: KeyObject = keys.privateKey): string {
  const payload = JSON.stringify({ format: RECIPE_FORMAT, issued: '2026-10-27', ...base, ...fields })
  return JSON.stringify({ signed: payload, signature: sign(null, Buffer.from(payload), key).toString('base64') })
}

describe('reading a signed recipe', () => {
  it('the bundled recipe verifies against the app key (a release cannot ship one the app refuses)', () => {
    expect(bundledRecipe()).toMatchObject({ endpoint: 'https://music.youtube.com/youtubei/v1', row: 'musicResponsiveListItemRenderer' })
  })

  it('refuses a recipe changed after signing', () => {
    const doc = JSON.parse(signed({ sequence: 2 }))
    doc.signed = doc.signed.replace('WEB_REMIX', 'WEB_EVIL')
    expect(() => parseRecipe(JSON.stringify(doc), keys.publicKey)).toThrow('bad signature')
  })

  it('refuses one signed by another key', () => {
    expect(() => parseRecipe(signed({ sequence: 2 }, generateKeyPairSync('ed25519').privateKey), keys.publicKey)).toThrow('bad signature')
  })

  it('refuses a signed door list passed off as a recipe', () => {
    expect(() => parseRecipe(signed({ sequence: 2, format: 'babidiboo-doors/1' }), keys.publicKey)).toThrow('unknown format')
  })

  it('only sends requests to youtube.com, without credentials of its own', () => {
    expect(() => parseRecipe(signed({ sequence: 2, endpoint: 'https://evil.example/youtubei/v1' }), keys.publicKey)).toThrow('not on youtube.com')
    expect(() => parseRecipe(signed({ sequence: 2, endpoint: 'http://music.youtube.com/youtubei/v1' }), keys.publicKey)).toThrow('bad endpoint')
    expect(() => parseRecipe(signed({ sequence: 2, endpoint: 'https://youtube.com.evil.example/v1' }), keys.publicKey)).toThrow('not on youtube.com')
    expect(() => parseRecipe(signed({ sequence: 2, headers: { cookie: 'SID=x' } }), keys.publicKey)).toThrow('may not carry "cookie"')
  })
})

function memoryStore(initial: string | null = null): RecipeStore & { saved: string | null } {
  const store = {
    saved: initial,
    load: () => store.saved,
    save: (document: string) => void (store.saved = document)
  }
  return store
}

/** A builds folder serving `answers` in turn (a string = the file, an Error = the route failed). */
function folder(answers: (string | Error)[]): BuildsSource & { asked: number } {
  const source = {
    asked: 0,
    async run<T>(_what: string, job: (route: BuildsRoute) => Promise<T>): Promise<T> {
      const answer = answers[source.asked++] ?? new Error('nothing more scripted')
      if (answer instanceof Error) throw answer
      const http = { text: async () => answer } as unknown as BuildsRoute['http']
      return job({ via: 'tor', base: 'http://door.onion', http, socks: null })
    }
  }
  return source
}

function book(options: { stored?: string | null; answers?: (string | Error)[] } = {}) {
  const store = memoryStore(options.stored ?? null)
  const builds = folder(options.answers ?? [])
  const logs: string[] = []
  let clock = 0
  const recipes = createRecipeBook({
    store,
    builds,
    publicKey: keys.publicKey,
    bundledDocument: signed({ sequence: 3 }),
    log: (message) => logs.push(message),
    now: () => clock
  })
  return { recipes, store, builds, logs, advance: (ms: number) => (clock += ms) }
}

describe('keeping the recipe current', () => {
  it('uses the bundled recipe until a newer one is learned', async () => {
    const { recipes, store } = book({ answers: [signed({ sequence: 4, row: 'musicShelfItem' })] })
    expect(recipes.current().sequence).toBe(3)
    await recipes.refresh()
    expect(recipes.current()).toMatchObject({ sequence: 4, row: 'musicShelfItem' })
    expect(recipes.bundled().sequence).toBe(3)
    expect(store.saved).not.toBeNull()
  })

  it('a stored newer recipe is in use from the next start, a stored older one is not (the app was updated past it)', () => {
    expect(book({ stored: signed({ sequence: 5 }) }).recipes.current().sequence).toBe(5)
    expect(book({ stored: signed({ sequence: 2 }) }).recipes.current().sequence).toBe(3)
  })

  it('ignores an older, same or unsigned recipe from the builds folder', async () => {
    for (const answer of [signed({ sequence: 2 }), signed({ sequence: 3 }), signed({ sequence: 9 }, generateKeyPairSync('ed25519').privateKey)]) {
      const { recipes, store } = book({ answers: [answer] })
      await recipes.refresh()
      expect(recipes.current().sequence).toBe(3)
      expect(store.saved).toBeNull()
    }
  })

  it('asks again only after six hours once a check went through, and again on the next try after a failure', async () => {
    const { recipes, builds, logs, advance } = book({ answers: [new Error('Tor did not start'), signed({ sequence: 3 }), signed({ sequence: 4 })] })
    await recipes.refresh()
    expect(logs.at(-1)).toContain('not checked (Tor did not start)')
    await recipes.refresh()
    expect(builds.asked).toBe(2)
    advance(RECIPE_EVERY_MS - 1)
    await recipes.refresh()
    expect(builds.asked).toBe(2)
    advance(1)
    await recipes.refresh()
    expect(recipes.current().sequence).toBe(4)
  })
})
