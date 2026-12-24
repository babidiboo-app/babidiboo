// Translation files: src/shared/i18n/locales/<language>/<namespace>.json, one namespace per
// feature so parallel slices never edit the same file. New files are picked up automatically.
// Both the renderer and main (tray menu, notes) load these resources.
import type { Language } from '../types/settings'

export type Resources = Record<string, Record<string, Record<string, unknown>>>

const files = import.meta.glob<Record<string, unknown>>('./locales/*/*.json', { eager: true, import: 'default' })

export function buildResources(input: Record<string, Record<string, unknown>>): Resources {
  const resources: Resources = {}
  for (const [path, content] of Object.entries(input)) {
    const match = /\/locales\/([a-z-]+)\/([A-Za-z0-9-]+)\.json$/.exec(path)
    if (!match) throw new Error(`Translation file outside the locales/<language>/<namespace>.json layout: ${path}`)
    const [, language, namespace] = match as unknown as [string, string, string]
    ;(resources[language] ??= {})[namespace] = content
  }
  return resources
}

export const resources = buildResources(files)
export const DEFAULT_NAMESPACE = 'common'
export const FALLBACK_LANGUAGE: Language = 'en'

/** Every leaf key of a translation object as a dotted path ("grab.units.songs"). */
export function leafKeys(value: unknown, prefix = ''): string[] {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return [prefix]
  return Object.entries(value).flatMap(([k, v]) => leafKeys(v, prefix ? `${prefix}.${k}` : k))
}
