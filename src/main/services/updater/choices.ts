// When the update windows may ask (SPEC › Updates, "Asking before updating"):
//   "Remind me later": ask again at the next launch or after 24 hours, whichever comes first.
//   "Ignore this update": never ask again for that version; a newer version asks again.
// Only "ignore" is stored (kv 'updates'/'ignored'): "later" ends with the launch by definition, so it lives
// in memory. Settings › Version and updates still shows an ignored version and can install it.
import type { Db } from '../../db/database'

export const REMIND_AFTER_MS = 24 * 60 * 60 * 1000

/** The stored "Ignore this update" choice. */
export interface IgnoreStore {
  /** The version the person chose to ignore, or null. */
  load(): string | null
  save(version: string): void
}

export function kvIgnoreStore(db: Db): IgnoreStore {
  const read = db.prepare("SELECT value FROM kv WHERE namespace = 'updates' AND key = 'ignored'")
  const write = db.prepare(
    `INSERT INTO kv (namespace, key, value, updated_at) VALUES ('updates', 'ignored', ?, ?)
     ON CONFLICT (namespace, key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
  )
  return {
    load: () => (read.get() as { value: string } | undefined)?.value ?? null,
    save: (version) => void write.run(version, new Date().toISOString())
  }
}

/** "Remind me later" in this launch: that version stays quiet until `until`. */
export interface Later {
  version: string
  until: number
}

/** True when a window may ask about `version` now. */
export function mayAsk(version: string, ignored: string | null, later: Later | null, now: number): boolean {
  if (ignored === version) return false
  return !(later && later.version === version && now < later.until)
}
