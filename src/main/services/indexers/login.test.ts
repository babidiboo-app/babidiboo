import { describe, expect, it } from 'vitest'
import { parseDefinition } from './cardigann/definition'
import type { SiteConfig } from './cardigann/execute'
import { cookieHeaderFrom, login } from './login'
import type { Sender, SentResponse } from './sender'

const def = (loginYaml: string) =>
  parseDefinition(`id: t
name: T
links: ["https://t.test/"]
settings:
  - {name: username, type: text}
  - {name: password, type: password}
login:
${loginYaml}
search:
  paths: [{path: s}]
  rows: {selector: tr}
  fields: {title: {selector: a}}
`)

const site = (loginYaml: string, values: Record<string, string> = { username: 'me', password: 'p@ss word' }): SiteConfig => ({ def: def(loginYaml), link: 'https://t.test/', values })

function fakeSender(answers: Partial<SentResponse>[]) {
  const sent: { url: string; method?: string; body?: unknown; headers?: Record<string, string> }[] = []
  const sender: Sender = {
    async send(_target, request) {
      sent.push(request)
      const a = answers.shift() ?? {}
      return { status: 200, headers: {}, text: '', ms: 0, challenged: false, ...a }
    }
  }
  return { sender, sent }
}

describe('cookieHeaderFrom', () => {
  it('keeps name=value of each cookie and drops attributes and deletions', () => {
    expect(cookieHeaderFrom('uid=1; Path=/; HttpOnly, sess=abc; Expires=Wed, 01 Jan 2031 00:00:00 GMT, old=deleted; Max-Age=0')).toBe('uid=1; sess=abc')
    expect(cookieHeaderFrom(undefined)).toBe('')
  })
})

describe('login', () => {
  it('cookie method uses the pasted cookie and sends nothing', async () => {
    const { sender, sent } = fakeSender([])
    expect(await login(site('  method: cookie', { cookie: ' a=1; b=2 ' }), sender)).toBe('a=1; b=2')
    expect(sent).toEqual([])
  })

  it('post method sends the templated inputs as a form and returns the cookies it gets', async () => {
    const { sender, sent } = fakeSender([{ headers: { 'set-cookie': 'sid=xyz; Path=/' } }])
    const cookie = await login(site('  method: post\n  path: takelogin.php\n  inputs:\n    user: "{{ .Config.username }}"\n    pass: "{{ .Config.password }}"'), sender)
    expect(cookie).toBe('sid=xyz')
    expect(sent[0]).toMatchObject({ url: 'https://t.test/takelogin.php', method: 'POST' })
    expect(new URLSearchParams(String(sent[0]!.body)).get('pass')).toBe('p@ss word')
  })

  it('get method puts the inputs in the address', async () => {
    const { sender, sent } = fakeSender([{ headers: { 'set-cookie': 'k=v' } }])
    await login(site('  method: get\n  path: login\n  inputs:\n    u: "{{ .Config.username }}"'), sender)
    expect(sent[0]!.url).toBe('https://t.test/login?u=me')
    expect(sent[0]!.method).toBeUndefined()
  })

  it('form method reads the hidden fields of the login page and submits them with the credentials', async () => {
    const page = '<form id="login" action="/do-login" method="post"><input type="hidden" name="csrf" value="tok"><input name="user"><input type="submit" name="go" value="Go"></form>'
    const { sender, sent } = fakeSender([{ text: page, headers: { 'set-cookie': 'pre=1' } }, { headers: { 'set-cookie': 'sid=2' } }])
    const cookie = await login(site('  method: form\n  path: login\n  form: "#login"\n  inputs:\n    user: "{{ .Config.username }}"'), sender)
    expect(sent[1]).toMatchObject({ url: 'https://t.test/do-login', method: 'POST', headers: { cookie: 'pre=1' } })
    const body = new URLSearchParams(String(sent[1]!.body))
    expect(body.get('csrf')).toBe('tok')
    expect(body.get('user')).toBe('me')
    expect(body.has('go')).toBe(false)
    expect(cookie).toBe('pre=1; sid=2')
  })

  it('reports a refused login with the site message', async () => {
    const { sender } = fakeSender([{ text: '<div class="err">Wrong password</div>' }])
    await expect(login(site('  method: post\n  path: l\n  error:\n    - selector: div.err'), sender)).rejects.toMatchObject({ code: 'FORBIDDEN', message: expect.stringContaining('Wrong password') })
  })

  it('refuses a login method it cannot do, and a form page without a form', async () => {
    const { sender } = fakeSender([{ text: '<p>no form</p>' }])
    await expect(login(site('  method: oneurl\n  path: l'), sender)).rejects.toMatchObject({ code: 'NOT_IMPLEMENTED' })
    await expect(login(site('  method: form\n  path: l'), sender)).rejects.toMatchObject({ code: 'NETWORK' })
  })

  it('a definition without login needs no cookie', async () => {
    const { sender } = fakeSender([])
    const s = site('  method: cookie')
    s.def.login = undefined
    expect(await login(s, sender)).toBe('')
  })
})
