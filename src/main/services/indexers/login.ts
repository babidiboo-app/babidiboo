// Logging in to a site that needs an account. Returns the Cookie header to send with every search.
// Methods: cookie (the user pasted one), get / post (credentials in one request: API-key and
// token sites), form (read the login page's form, fill it, submit). Anything else is refused
// with a clear error rather than half-working.
import * as cheerio from 'cheerio'
import { AppError } from '@shared/errors'
import type { HttpRequest } from '../../http/polite'
import { configVars, type SiteConfig } from './cardigann/execute'
import { renderTemplate } from './cardigann/template'
import type { Sender } from './sender'

/** "a=1; Path=/, b=2; Expires=Wed, 01 Jan 2031 00:00:00 GMT" → "a=1; b=2". */
export function cookieHeaderFrom(setCookie: string | undefined): string {
  if (!setCookie) return ''
  return setCookie
    .split(/,(?=\s*[^;,=\s]+=)/)
    .map((c) => c.split(';')[0]!.trim())
    .filter((c) => c.includes('=') && !c.endsWith('=deleted'))
    .join('; ')
}

export async function login(site: SiteConfig, sender: Sender): Promise<string> {
  const spec = site.def.login
  const target = { name: site.def.name, delaySeconds: site.def.requestDelay, encoding: site.def.encoding }
  const vars = configVars(site.def, site.link, site.values)
  if (!spec) return ''
  if (spec.method === 'cookie') return site.values.cookie?.trim() ?? ''
  if (spec.method !== 'get' && spec.method !== 'post' && spec.method !== 'form') {
    throw new AppError('NOT_IMPLEMENTED', `${site.def.name} needs a login this app cannot do yet (${spec.method ?? 'unknown'})`)
  }
  const url = new URL(renderTemplate(spec.path ?? '', vars, { escape: encodeURIComponent }).replace(/^\/+/, ''), site.link)
  const params = new URLSearchParams(url.search)
  let post = spec.method !== 'get'
  let cookie = ''
  if (spec.method === 'form') {
    const page = await sender.send(target, { url: url.toString() })
    cookie = cookieHeaderFrom(page.headers['set-cookie'])
    const $ = cheerio.load(page.text)
    const form = $(spec.form ?? 'form').first()
    if (form.length === 0) throw new AppError('NETWORK', `The login page of ${site.def.name} has no form`)
    form.find('input[name]').each((_, el) => {
      const input = $(el)
      const type = (input.attr('type') ?? 'text').toLowerCase()
      if (type === 'submit' || type === 'button' || type === 'checkbox') return
      params.set(input.attr('name')!, input.attr('value') ?? '')
    })
    const action = form.attr('action')
    if (action) url.href = new URL(action, url).href
    post = (form.attr('method') ?? 'post').toLowerCase() !== 'get'
  }
  for (const [name, template] of Object.entries(spec.inputs ?? {})) params.set(name, renderTemplate(String(template), vars))

  url.search = post ? '' : params.toString()
  const headers: Record<string, string> = cookie ? { cookie } : {}
  const request: HttpRequest = post
    ? { url: url.toString(), method: 'POST', headers: { ...headers, 'content-type': 'application/x-www-form-urlencoded' }, body: params.toString() }
    : { url: url.toString(), headers }
  const res = await sender.send(target, request)
  for (const { selector } of spec.error ?? []) {
    const refusal = cheerio.load(res.text)(selector).first()
    if (refusal.length > 0) throw new AppError('FORBIDDEN', `${site.def.name} refused the login: ${refusal.text().trim().slice(0, 120)}`)
  }
  return [cookie, cookieHeaderFrom(res.headers['set-cookie'])].filter(Boolean).join('; ')
}
