// Cardigann site definitions: the YAML format Prowlarr and Jackett publish. Only the parts this
// engine runs are typed; parseDefinition rejects a file that lacks them.
import { parse } from 'yaml'

export interface FilterBlock {
  name: string
  args?: string | number | (string | number)[]
}

export interface SettingField {
  name: string
  /** text, password, checkbox, select, or one of the info* kinds (display only). */
  type: string
  label?: string
  default?: string | boolean | number
  options?: Record<string, string>
}

export interface FieldSpec {
  selector?: string
  attribute?: string
  /** A literal (templated) value instead of a selector. */
  text?: string | number
  optional?: boolean
  default?: string | number
  /** JSON/HTML value → mapped value; "*" is the catch-all. */
  case?: Record<string, string | number>
  remove?: string
  filters?: FilterBlock[]
}

export interface RowsSpec {
  selector: string
  /** JSON: a property of each row that holds the real rows. */
  attribute?: string
  multiple?: boolean
  missingAttributeEqualsNoResults?: boolean
  count?: { selector: string }
  filters?: FilterBlock[]
}

export interface PathSpec {
  path: string
  method?: string
  inputs?: Record<string, string | number | boolean>
  response?: { type?: 'html' | 'json' | 'xml' }
  followredirect?: boolean
  inheritinputs?: boolean
}

export interface LoginSpec {
  path?: string
  /** cookie, get, post or form. */
  method?: string
  inputs?: Record<string, string | number | boolean>
  /** CSS selector of the login form on the page (method form). Default "form". */
  form?: string
  /** Elements that, when present in the answer, mean the login was refused. */
  error?: { selector: string }[]
  /** A page only a logged-in person gets, and what must be on it. */
  test?: { path?: string; selector?: string }
}

export interface Definition {
  id: string
  name: string
  description: string
  type: 'public' | 'semi-private' | 'private'
  language: string
  encoding?: string
  /** Seconds between two requests to this site. */
  requestDelay?: number
  links: string[]
  legacylinks: string[]
  categorymappings: { id: string; cat: string }[]
  settings: SettingField[]
  login?: LoginSpec
  download?: { selectors: { selector: string; attribute?: string; filters?: FilterBlock[] }[] }
  search: {
    paths: PathSpec[]
    inputs?: Record<string, string | number | boolean>
    keywordsfilters?: FilterBlock[]
    headers?: Record<string, string | string[]>
    rows: RowsSpec
    /** Field names may carry a "|optional" suffix in older definitions; parseDefinition strips it. */
    fields: Record<string, FieldSpec>
  }
}

type Plain = Record<string, unknown>
const isPlain = (value: unknown): value is Plain => typeof value === 'object' && value !== null && !Array.isArray(value)

export class DefinitionError extends Error {}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

/**
 * What the site carries. Most definitions list `caps.categorymappings` (id + Newznab category);
 * older ones only have `caps.categories`, a plain id → category map (EZTV: `1: TV`).
 */
function categoryMappings(caps: unknown): Definition['categorymappings'] {
  if (!isPlain(caps)) return []
  const mappings = Array.isArray(caps.categorymappings) ? caps.categorymappings : []
  const plain = isPlain(caps.categories) ? Object.entries(caps.categories) : []
  return [
    ...mappings.filter(isPlain).map((m) => ({ id: String(m.id), cat: String(m.cat ?? '') })),
    ...plain.map(([id, cat]) => ({ id, cat: String(cat ?? '') }))
  ]
}

export function parseDefinition(yamlText: string): Definition {
  const raw: unknown = parse(yamlText)
  if (!isPlain(raw)) throw new DefinitionError('Definition is not a mapping')
  const { id, name, search } = raw
  if (typeof id !== 'string' || typeof name !== 'string') throw new DefinitionError('Definition needs an id and a name')
  // A few definitions give one `path:` next to the inputs instead of a `paths:` list.
  const paths = isPlain(search) && typeof search.path === 'string' && !Array.isArray(search.paths) ? [{ path: search.path }] : isPlain(search) ? search.paths : null
  if (!isPlain(search) || !Array.isArray(paths) || !isPlain(search.rows) || !isPlain(search.fields))
    throw new DefinitionError(`${id}: search needs paths, rows and fields`)
  const fields: Record<string, FieldSpec> = {}
  for (const [key, spec] of Object.entries(search.fields)) {
    const [fieldName = key, modifier] = key.split('|')
    fields[fieldName] = { ...(spec as FieldSpec), ...(modifier === 'optional' ? { optional: true } : {}) }
  }
  const type = raw.type === 'private' || raw.type === 'semi-private' ? raw.type : 'public'
  return {
    id,
    name,
    description: typeof raw.description === 'string' ? raw.description : '',
    type,
    language: typeof raw.language === 'string' ? raw.language : 'en-US',
    encoding: typeof raw.encoding === 'string' ? raw.encoding : undefined,
    requestDelay: typeof raw.requestDelay === 'number' ? raw.requestDelay : undefined,
    links: strings(raw.links),
    legacylinks: strings(raw.legacylinks),
    categorymappings: categoryMappings(raw.caps),
    settings: Array.isArray(raw.settings) ? (raw.settings as SettingField[]) : [],
    login: isPlain(raw.login) ? (raw.login as LoginSpec) : undefined,
    download: isPlain(raw.download) ? (raw.download as Definition['download']) : undefined,
    search: { ...(search as unknown as Definition['search']), paths: paths as PathSpec[], fields }
  }
}
