// Runs a Cardigann definition: turns a query into HTTP requests and a response into candidates.
// Pure: no network, no database. The service owns sending, addresses, cookies and health.
import * as cheerio from 'cheerio'
import type { IndexerQuery } from '..'
import { fromUnknown } from './dates'
import type { Definition, FieldSpec, SettingField } from './definition'
import { applyFilters, jsonPathValue } from './filters'
import { renderTemplate, type TemplateVars } from './template'

export type ResponseKind = 'html' | 'json' | 'xml'

export interface BuiltRequest {
  url: string
  method: 'GET' | 'POST'
  headers: Record<string, string>
  body?: string
  kind: ResponseKind
}

/** One row of a result page, before it becomes a RawRelease. */
export interface Candidate {
  title: string
  /** Absolute magnet link or .torrent URL, when the row has one. */
  magnet: string | null
  torrentUrl: string | null
  /** Page that holds the real download link (definition.download); set when the row has none. */
  downloadPage: string | null
  /** The row's own page (definition field `details`): YTS's film page, which says what each copy speaks. */
  detailsPage: string | null
  infohash: string | null
  sizeBytes: number | null
  seeders: number | null
  leechers: number | null
  publishedAt: string | null
  /** Newznab category path ("Movies/HD") when the site's category is known. */
  category: string | null
}

const SEEDER_LIMIT = 5_000_000
const SIZE_UNITS: Record<string, number> = { b: 1, o: 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4, p: 1024 ** 5 }

/** "1.5 GB", "700 MiB", "1,5 Go", "123456" → bytes. A cell with more in it ("1.5 GB<span>120</span>" reads "1.5 GB120") gives its first "number unit". */
export function parseSize(text: string): number | null {
  const m = /^\s*([\d.,]+)\s*([kmgtp]?)(?:i?[bo])?\s*$/i.exec(text) ?? /(\d[\d.,]*)\s*([kmgtp])i?[bo]/i.exec(text)
  if (!m) return null
  let number = m[1]!
  // "1,234.5" and "1.234,5" are thousands separators; a lone comma followed by 1-2 digits is a decimal point.
  number = /,\d{1,2}$/.test(number) && !number.includes('.') ? number.replace(',', '.') : number.replace(/,/g, '')
  const value = Number(number)
  if (Number.isNaN(value)) return null
  return Math.round(value * (SIZE_UNITS[m[2]!.toLowerCase() || 'b'] ?? 1))
}

function parseCount(text: string | null | undefined): number | null {
  if (!text) return null
  const digits = text.replace(/[^\d]/g, '')
  if (!digits) return null
  const n = Number(digits)
  return n >= SEEDER_LIMIT ? null : n
}

export function infohashOf(value: string | null | undefined, magnet: string | null): string | null {
  const direct = value?.trim()
  if (direct && /^([0-9a-f]{40}|[a-z2-7]{32})$/i.test(direct)) return direct.toLowerCase()
  const fromMagnet = magnet ? /xt=urn:btih:([0-9a-z]{32,40})/i.exec(magnet)?.[1] : null
  return fromMagnet ? fromMagnet.toLowerCase() : null
}

// ── variables ──────────────────────────────────────────────────────────────

const TRUE_WORDS: Record<string, true> = { true: true, '1': true, on: true, yes: true }

/**
 * Sites that let the user pick the order of their answers default to "newest first" (1337x,
 * LimeTorrents). We only ever read the first page or two, and for a TV season that page is full of
 * other shows' newest episodes while the season pack sits further down, so the best-seeded copies
 * must come first. Returns the option of such a setting that sorts by seeders, if there is one.
 */
export function seedersFirst(setting: SettingField): string | undefined {
  if (setting.name !== 'sort' || setting.type !== 'select') return undefined
  return Object.keys(setting.options ?? {}).find((key) => /^seed/i.test(key))
}

/** `.Config.*`: the definition's settings with the user's values over our defaults (seeders first for `sort`), over the definition's. */
export function configVars(def: Definition, link: string, values: Record<string, string>): TemplateVars {
  const vars: TemplateVars = { '.Config.sitelink': link }
  for (const setting of def.settings) {
    if (setting.type.startsWith('info')) continue
    const given = values[setting.name]
    const raw = given ?? seedersFirst(setting) ?? (setting.default === undefined ? '' : String(setting.default))
    vars[`.Config.${setting.name}`] = setting.type === 'checkbox' ? (Object.hasOwn(TRUE_WORDS, raw.toLowerCase()) ? 'True' : null) : raw
  }
  return vars
}

const ROOTS: Record<IndexerQuery['media'], { prefix: string; type: string }> = {
  movie: { prefix: 'Movies', type: 'movie' },
  tv: { prefix: 'TV', type: 'tvsearch' },
  music: { prefix: 'Audio', type: 'music' },
  audiobook: { prefix: 'Audio/Audiobook', type: 'book' },
  book: { prefix: 'Books', type: 'book' }
}

export type CategoryRoot = IndexerQuery['media'] | 'other' | 'unrelated' | null

export function categoryRoot(cat: string | null): CategoryRoot {
  if (!cat) return null
  if (cat.startsWith('Movies')) return 'movie'
  if (cat.startsWith('TV')) return 'tv'
  if (cat.startsWith('Audio/Audiobook')) return 'audiobook'
  if (cat.startsWith('Audio')) return 'music'
  if (cat.startsWith('Books')) return 'book'
  return cat.startsWith('Other') ? 'other' : 'unrelated'
}

/** Whether a category answers a search: sites file audiobooks as a kind of audio, so a music search takes them too. */
export const rootServes = (root: CategoryRoot, media: IndexerQuery['media']): boolean =>
  root === media || (media === 'music' && root === 'audiobook')

/** The query text, with the season/episode tag added when the caller gave numbers but not the tag. */
export function textWithSeasonTag(query: IndexerQuery): string {
  const text = query.text.trim()
  if (query.media !== 'tv' || query.season === undefined || /\bS\d{1,3}(E\d+)?\b/i.test(text)) return text
  return `${text} S${String(query.season).padStart(2, '0')}${query.episode === undefined ? '' : `E${String(query.episode).padStart(2, '0')}`}`
}

function queryVars(def: Definition, query: IndexerQuery, base: TemplateVars): TemplateVars {
  const vars: TemplateVars = { ...base, '.True': 'True', '.False': null, '.Today.Year': String(new Date().getUTCFullYear()) }
  const keywords = applyFilters(textWithSeasonTag(query), def.search.keywordsfilters, vars).trim()
  const root = ROOTS[query.media]
  const set = (name: string, value: string | number | undefined): void => {
    vars[`.Query.${name}`] = value === undefined ? null : String(value)
  }
  vars['.Keywords'] = keywords
  set('Q', keywords)
  set('Keywords', keywords)
  set('Type', root.type)
  set('IMDBID', query.imdbId)
  set('TMDBID', query.tmdbId)
  set('Season', query.season)
  set('Ep', query.episode)
  set('Artist', query.artist)
  set('Album', query.album)
  set('Author', query.author)
  vars['.Categories'] = def.categorymappings.filter((m) => rootServes(categoryRoot(m.cat), query.media)).map((m) => m.id)
  return vars
}

// ── requests ───────────────────────────────────────────────────────────────

function resolveUrl(link: string, path: string): string {
  if (/^https?:\/\//i.test(path)) return path
  if (path.startsWith('//')) return `https:${path}`
  return new URL(path.replace(/^\/+/, ''), link).toString()
}

export interface SiteConfig {
  def: Definition
  /** The address in use, with a trailing slash. */
  link: string
  /** What the user typed in the account form, by setting name. */
  values: Record<string, string>
}

/** Requests that ask a site for `query`: one per distinct search path. */
export function buildRequests(site: SiteConfig, query: IndexerQuery): BuiltRequest[] {
  const { def, link } = site
  const vars = queryVars(def, query, configVars(def, link, site.values))
  const out: BuiltRequest[] = []
  const seen: Record<string, true> = {}
  const headers: Record<string, string> = {}
  for (const [name, value] of Object.entries(def.search.headers ?? {})) {
    headers[name.toLowerCase()] = renderTemplate(Array.isArray(value) ? (value[0] ?? '') : value, vars)
  }
  for (const spec of def.search.paths) {
    const url = new URL(resolveUrl(link, renderTemplate(spec.path, vars, { escape: encodeURIComponent })))
    const params = new URLSearchParams(url.search)
    const inputs = spec.inheritinputs === false ? (spec.inputs ?? {}) : { ...def.search.inputs, ...spec.inputs }
    for (const [name, template] of Object.entries(inputs)) {
      const value = renderTemplate(String(template), vars).trim()
      if (value !== '') params.set(name, value)
    }
    const method = spec.method?.toUpperCase() === 'POST' ? 'POST' : 'GET'
    const kind = spec.response?.type ?? 'html'
    let request: BuiltRequest
    if (method === 'POST') {
      url.search = ''
      request = { url: url.toString(), method, headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: params.toString(), kind }
    } else {
      url.search = params.toString()
      request = { url: url.toString(), method, headers: { ...headers }, kind }
    }
    const key = `${request.method} ${request.url} ${request.body ?? ''}`
    if (seen[key]) continue
    seen[key] = true
    out.push(request)
  }
  return out
}

// ── rows ───────────────────────────────────────────────────────────────────

type Raw = string | null

class Row {
  constructor(
    readonly vars: TemplateVars,
    readonly read: (spec: FieldSpec, vars: TemplateVars) => Raw
  ) {}
}

type Selection = ReturnType<cheerio.CheerioAPI>

function htmlReader(row: Selection) {
  return (spec: FieldSpec, vars: TemplateVars): Raw => {
    if (!spec.selector) return null
    const selector = renderTemplate(spec.selector, vars)
    const inside = row.find(selector).first()
    let el: Selection = inside.length === 0 && row.is(selector) ? row : inside
    if (el.length === 0) return null
    if (spec.remove) {
      el = el.clone()
      el.find(spec.remove).remove()
    }
    if (spec.case) {
      for (const [key, mapped] of Object.entries(spec.case)) if (key !== '*' && el.is(key)) return String(mapped)
      return spec.case['*'] === undefined ? null : String(spec.case['*'])
    }
    const value = spec.attribute ? el.attr(renderTemplate(spec.attribute, vars)) : el.text()
    return value === undefined ? null : value.trim()
  }
}

function scalar(value: unknown): Raw {
  if (value === null || value === undefined) return null
  if (Array.isArray(value)) return value.map(String).join(',')
  return typeof value === 'object' ? JSON.stringify(value) : String(value)
}

function jsonReader(row: unknown, parent: unknown) {
  return (spec: FieldSpec, vars: TemplateVars): Raw => {
    if (!spec.selector) return null
    const selector = renderTemplate(spec.selector, vars)
    const value = scalar(selector.startsWith('..') ? jsonPathValue(parent, selector.slice(2)) : jsonPathValue(row, selector))
    if (value === null || !spec.case) return value
    return Object.hasOwn(spec.case, value) ? String(spec.case[value]) : spec.case['*'] === undefined ? null : String(spec.case['*'])
  }
}

function jsonRows(root: unknown, site: SiteConfig, vars: TemplateVars): Row[] {
  const spec = site.def.search.rows
  // A trailing jQuery-style filter (":has(...)", ":not(...)") cannot be applied to JSON; the path before it is.
  const path = renderTemplate(spec.selector, vars).replace(/:(has|not|contains)\(.*$/s, '')
  if (spec.count) {
    const total = scalar(jsonPathValue(root, renderTemplate(spec.count.selector, vars)))
    if (total !== null && Number(total) === 0) return []
  }
  const found = path === '$' || path === '' ? root : jsonPathValue(root, path)
  const parents = Array.isArray(found) ? found : found === undefined || found === null ? [] : [found]
  const rows: Row[] = []
  for (const parent of parents) {
    if (!spec.attribute) {
      rows.push(new Row(vars, jsonReader(parent, null)))
      continue
    }
    const inner = jsonPathValue(parent, spec.attribute)
    if (inner === undefined || inner === null) continue
    for (const item of spec.multiple && Array.isArray(inner) ? inner : [inner]) rows.push(new Row(vars, jsonReader(item, parent)))
  }
  return rows
}

function markupRows(body: string, kind: 'html' | 'xml', site: SiteConfig, vars: TemplateVars): Row[] {
  const $ = cheerio.load(body, kind === 'xml' ? { xml: true } : undefined)
  const selector = renderTemplate(site.def.search.rows.selector, vars)
  return $(selector)
    .toArray()
    .map((el) => new Row(vars, htmlReader($(el))))
}

/**
 * A site's category id can map to several categories (Nyaa lists its anime under both TV/Anime and
 * Movies/Other so film searches find it): the one of the kind asked for wins, else the first.
 */
function categoryOf(site: SiteConfig, id: string | null | undefined, media: IndexerQuery['media']): string | null {
  const key = id?.trim()
  if (!key) return null
  const all = site.def.categorymappings.filter((m) => m.id === key)
  return (all.find((m) => rootServes(categoryRoot(m.cat), media)) ?? all[0])?.cat ?? null
}

function toCandidate(site: SiteConfig, r: Record<string, string | null>, media: IndexerQuery['media']): Candidate | null {
  const title = r.title?.trim()
  if (!title) return null
  const abs = (url: string | null | undefined): string | null => {
    const value = url?.trim()
    return value ? (value.startsWith('magnet:') ? value : resolveUrl(site.link, value)) : null
  }
  const given = abs(r.magnet) ?? abs(r.download)
  const magnet = given?.startsWith('magnet:') ? given : null
  const link = magnet ? null : given
  const needsPage = link !== null && site.def.download !== undefined
  let publishedAt: string | null = null
  try {
    publishedAt = r.date?.trim() ? fromUnknown(r.date.trim()) : null
  } catch {
    publishedAt = null
  }
  return {
    title,
    magnet,
    torrentUrl: needsPage ? null : link,
    downloadPage: needsPage ? link : null,
    detailsPage: abs(r.details),
    infohash: infohashOf(r.infohash, magnet),
    sizeBytes: r.size ? parseSize(r.size.trim()) : null,
    seeders: parseCount(r.seeders),
    leechers: parseCount(r.leechers),
    publishedAt,
    category: categoryOf(site, r.category, media)
  }
}

/** Reads every row of a response; a row that lacks a required field is dropped, not fatal. */
export function parseResponse(site: SiteConfig, kind: ResponseKind, body: string, query: IndexerQuery): Candidate[] {
  const base = queryVars(site.def, query, configVars(site.def, site.link, site.values))
  const rows = kind === 'json' ? jsonRows(JSON.parse(body), site, base) : markupRows(body, kind, site, base)
  const out: Candidate[] = []
  for (const row of rows) {
    const result = readFields(site.def.search.fields, row)
    const candidate = result && toCandidate(site, result, query.media)
    if (candidate) out.push(candidate)
  }
  return out
}

function readFields(fields: Definition['search']['fields'], row: Row): Record<string, string | null> | null {
  const vars: TemplateVars = { ...row.vars }
  const result: Record<string, string | null> = {}
  for (const [name, spec] of Object.entries(fields)) {
    const fallback = (): string | null => (spec.default === undefined ? null : renderTemplate(String(spec.default), vars))
    let value: string | null
    try {
      const raw = spec.text !== undefined && !spec.selector ? renderTemplate(String(spec.text), vars) : row.read(spec, vars)
      if (raw === null) {
        if (!spec.optional) return null
        value = fallback()
      } else {
        value = applyFilters(raw, spec.filters, vars).trim()
        if (value === '' && spec.optional) value = fallback() ?? ''
      }
    } catch {
      if (!spec.optional) return null
      value = fallback()
    }
    result[name] = value
    vars[`.Result.${name}`] = value
  }
  return result
}

/** Looks for the real download link on a details page, trying each selector in turn. */
export function findDownload(site: SiteConfig, html: string): string | null {
  const $ = cheerio.load(html)
  const vars: TemplateVars = { ...configVars(site.def, site.link, site.values), '.True': 'True', '.False': null }
  for (const spec of site.def.download?.selectors ?? []) {
    const el = $(renderTemplate(spec.selector, vars)).first()
    if (el.length === 0) continue
    const raw = spec.attribute ? el.attr(spec.attribute) : el.text()
    const value = applyFilters(raw?.trim() ?? '', spec.filters, vars).trim()
    if (value) return value.startsWith('magnet:') ? value : resolveUrl(site.link, value)
  }
  return null
}

export function settingFields(def: Definition): SettingField[] {
  return def.settings.filter((s) => !s.type.startsWith('info'))
}
