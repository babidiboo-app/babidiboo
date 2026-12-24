// The value filters a Cardigann field or keywords block can chain. A filter that does not apply
// (regexp with no match, split past the end) leaves an empty string, as the other Cardigann
// engines do; a malformed one throws so the field falls back to its default or the row is dropped.
import { decodeHTML, escapeUTF8 } from 'entities'
import { DateError, fromTimeAgo, fromUnknown, parseWithLayout } from './dates'
import { toJsRegExp } from './regex'
import { jsReplacement, renderTemplate, type TemplateVars } from './template'
import type { FilterBlock } from './definition'

const asList = (args: unknown): string[] => (Array.isArray(args) ? args.map(String) : args === undefined || args === null ? [] : [String(args)])

const WINDOWS_FORBIDDEN = /[<>:"/\\|?*\u0000-\u001f]/g

export function applyFilters(input: string, filters: FilterBlock[] | undefined, vars: TemplateVars): string {
  let data = input
  for (const filter of filters ?? []) data = applyFilter(data, filter, vars)
  return data
}

function applyFilter(data: string, filter: FilterBlock, vars: TemplateVars): string {
  const args = asList(filter.args)
  const arg0 = args[0] ?? ''
  switch (filter.name) {
    case 'querystring':
      return new URLSearchParams(data.includes('?') ? data.slice(data.indexOf('?') + 1) : data).get(arg0) ?? ''
    case 'dateparse':
    case 'timeparse':
      try {
        return parseWithLayout(data, arg0)
      } catch (error) {
        if (error instanceof DateError) return data
        throw error
      }
    case 'regexp':
      return toJsRegExp(arg0, '').exec(data)?.[1] ?? ''
    case 're_replace':
      return data.replace(toJsRegExp(arg0), jsReplacement(renderTemplate(args[1] ?? '', vars)))
    case 'split': {
      const parts = data.split(arg0.charAt(0))
      const at = Number(args[1] ?? 0)
      return parts[at < 0 ? at + parts.length : at] ?? ''
    }
    case 'replace':
      return data.split(arg0).join(renderTemplate(args[1] ?? '', vars))
    case 'trim': {
      if (!args.length) return data.trim()
      const cut = arg0.charAt(0)
      let start = 0
      let end = data.length
      while (start < end && data[start] === cut) start++
      while (end > start && data[end - 1] === cut) end--
      return data.slice(start, end)
    }
    case 'prepend':
      return renderTemplate(arg0, vars) + data
    case 'append':
      return data + renderTemplate(arg0, vars)
    case 'tolower':
      return data.toLowerCase()
    case 'toupper':
      return data.toUpperCase()
    case 'base64decode':
      return Buffer.from(data.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8')
    case 'base64encode':
      return Buffer.from(data, 'utf8').toString('base64url')
    case 'urldecode':
      try {
        return decodeURIComponent(data.replace(/\+/g, ' '))
      } catch {
        return data
      }
    case 'urlencode':
      return encodeURIComponent(data)
    case 'htmldecode':
      return decodeHTML(data)
    case 'htmlencode':
      return escapeUTF8(data)
    case 'timeago':
    case 'reltime':
      return fromTimeAgo(data)
    case 'fuzzytime':
      return fromUnknown(data)
    case 'validfilename':
      return data.replace(WINDOWS_FORBIDDEN, '_')
    case 'diacritics':
      if (arg0 !== 'replace') throw new Error('Unsupported diacritics argument')
      return data.normalize('NFD').replace(/\p{Mn}/gu, '').normalize('NFC')
    case 'jsonjoinarray': {
      const found = jsonPathValue(JSON.parse(data), arg0)
      return Array.isArray(found) ? found.map(String).join(args[1] ?? ',') : String(found ?? '')
    }
    case 'validate': {
      const delimiters = /[,\s/)(.;[\]"|:]+/
      const allowed = arg0.toLowerCase().split(delimiters).filter(Boolean)
      const present = new Set(data.toLowerCase().split(delimiters).filter(Boolean))
      return allowed.filter((word) => present.has(word)).join(', ')
    }
    case 'hexdump':
    case 'strdump':
      return data
    default:
      // Same as the other engines: an unknown filter is ignored, the rest of the chain still runs.
      return data
  }
}

/** Dotted path into parsed JSON ("data.movies", "files[0].name"); undefined when absent. */
export function jsonPathValue(root: unknown, path: string): unknown {
  let current: unknown = root
  const tokens = path.replace(/^\$\.?/, '').match(/[^.[\]]+|\[\d+\]/g) ?? []
  for (const token of tokens) {
    if (current === null || typeof current !== 'object') return undefined
    const key = token.startsWith('[') ? token.slice(1, -1) : token
    current = Reflect.get(current, key)
  }
  return current
}
