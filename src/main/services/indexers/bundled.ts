// The copy of both feeds that ships with the app (SPEC: used offline or when a feed is unreachable):
// the recommended-sites file, the catalogue of Prowlarr's torrent sites, and the full definitions
// of the recommended sites. Definitions of other catalogue sites come from the live feed.
import type { CatalogEntry, RecommendedSites } from '@shared/types'
import catalog from './data/catalog.json'
import recommended from './data/recommended.json'

const files = import.meta.glob<string>('./data/definitions/*.yml', { eager: true, query: '?raw', import: 'default' })

const definitions: Record<string, string> = {}
for (const [path, text] of Object.entries(files)) definitions[/([^/]+)\.yml$/.exec(path)![1]!] = text

export const bundledCatalog = catalog as CatalogEntry[]
export const bundledRecommended = recommended as RecommendedSites

/** YAML text of a bundled definition, or null when it only exists in the live feed. */
export const bundledDefinition = (id: string): string | null => definitions[id] ?? null
