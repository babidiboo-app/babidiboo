import type { Settings, SettingsPatch } from '@shared/types'

type Plain = Record<string, unknown>
const isPlain = (v: unknown): v is Plain => typeof v === 'object' && v !== null && !Array.isArray(v)

function merge(base: unknown, patch: unknown): unknown {
  if (!isPlain(base) || !isPlain(patch)) return patch === undefined ? base : patch
  const out: Plain = { ...base }
  for (const [key, value] of Object.entries(patch)) if (value !== undefined) out[key] = merge(out[key], value)
  return out
}

/** Same merge rule main uses for settings.update: objects merge deeply, arrays replace. */
export function applyPatch(settings: Settings, patch: SettingsPatch): Settings {
  return merge(settings, patch) as Settings
}
