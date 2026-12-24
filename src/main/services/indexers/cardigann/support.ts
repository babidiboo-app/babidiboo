import { buildRequests } from './execute'
import type { Definition } from './definition'

const LOGINS = new Set(['cookie', 'get', 'post', 'form'])

/**
 * Why the engine cannot run this definition, or null when it can. A site that fails this is never added:
 * the picker hides the ones known up front, and saving one that slipped through is refused with this reason.
 */
export function unsupportedReason(def: Definition): string | null {
  if (def.login && !LOGINS.has(def.login.method ?? '')) return `its login (${def.login.method ?? 'no method'}) is not supported`
  try {
    const values: Record<string, string> = {}
    for (const setting of def.settings) if (setting.default !== undefined) values[setting.name] = String(setting.default)
    buildRequests({ def, link: def.links[0] ?? 'https://site.invalid/', values }, { media: 'movie', text: 'test' })
  } catch (error) {
    return `its search cannot be built (${error instanceof Error ? error.message : String(error)})`
  }
  return null
}
