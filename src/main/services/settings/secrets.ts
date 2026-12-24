// Encrypted secrets in the `secrets` table: debrid key, TMDB key, Fanart.tv key, and site
// credentials (name "site:<definitionId>", value = JSON of the credential fields).
// Encryption is Electron safeStorage in the app; tests inject a fake Cipher.
import type { Db } from '../../db/database'

export interface Cipher {
  /** False when the OS has no keyring: the secret is then stored as plain text (SPEC allows it). */
  available(): boolean
  encrypt(plain: string): Uint8Array
  decrypt(data: Uint8Array): string
}

export interface SecretStore {
  get(name: string): string | null
  /** null removes the secret. */
  set(name: string, value: string | null): void
  has(name: string): boolean
}

export function createSecretStore(db: Db, cipher: Cipher): SecretStore {
  const select = db.prepare('SELECT value, encrypted FROM secrets WHERE name = ?')
  const upsert = db.prepare(
    `INSERT INTO secrets (name, value, encrypted, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT (name) DO UPDATE SET value = excluded.value, encrypted = excluded.encrypted, updated_at = excluded.updated_at`
  )
  const remove = db.prepare('DELETE FROM secrets WHERE name = ?')
  return {
    get(name) {
      const row = select.get(name) as { value: Uint8Array; encrypted: number } | undefined
      if (!row) return null
      return row.encrypted ? cipher.decrypt(row.value) : new TextDecoder().decode(row.value)
    },
    set(name, value) {
      if (value === null) {
        remove.run(name)
        return
      }
      const encrypted = cipher.available()
      upsert.run(name, encrypted ? cipher.encrypt(value) : new TextEncoder().encode(value), encrypted ? 1 : 0, new Date().toISOString())
    },
    has(name) {
      return select.get(name) !== undefined
    }
  }
}
