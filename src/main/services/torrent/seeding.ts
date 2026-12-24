// Seeding rules in one place (SPEC "Seeding", L184-195).
import type { Settings } from '@shared/types'
import type { SeedLimits } from './protocol'

export const DAY_MS = 86_400_000
/** Default seeding stops after this long; files in the hidden folder (music only) after half of it. */
export const SEED_DAYS = 14
export const HIDDEN_SEED_DAYS = 7
const GB = 1_000_000_000

export type SeedingSettings = Settings['seeding']

export interface LimitInput {
  mode: SeedingSettings['mode']
  /** Lives in the hidden folder. */
  hidden: boolean
  /** Bytes the app fetched: "uploaded as much as it downloaded" means this much. */
  downloadedBytes: number
  /** Bytes already uploaded in earlier runs of the helper. */
  uploadedBytes: number
  /** When seeding began, ms since epoch. */
  startedAtMs: number
}

/** The limits to give the helper. null = no limit (Seed forever). Off never reaches this. */
export function seedLimits(input: LimitInput): SeedLimits | null {
  if (input.mode !== 'default') return null
  return {
    stopAtUploadedBytes: Math.max(0, input.downloadedBytes - input.uploadedBytes),
    stopAtEpochMs: input.startedAtMs + (input.hidden ? HIDDEN_SEED_DAYS : SEED_DAYS) * DAY_MS
  }
}

/** The hidden folder's cap: the bigger one only when the user opted into lossless music. */
export function hiddenCapBytes(seeding: SeedingSettings, allowLossless: boolean): number {
  return (allowLossless ? seeding.hiddenCapLosslessGB : seeding.hiddenCapLossyGB) * GB
}
