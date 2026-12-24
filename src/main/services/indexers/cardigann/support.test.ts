import { describe, expect, it } from 'vitest'
import { parseDefinition } from './definition'
import { unsupportedReason } from './support'

const base = `
id: demo
name: Demo
type: public
language: en-US
links: [https://demo.test/]
caps:
  categorymappings:
    - {id: 1, cat: Movies}
settings: []
search:
  paths:
    - path: /s
  inputs:
    q: "{{ .Keywords }}"
  rows: {selector: tr}
  fields:
    title: {selector: a}
    download: {selector: a, attribute: href}
`

describe('unsupportedReason', () => {
  it('accepts a plain definition and every login method the engine does', () => {
    expect(unsupportedReason(parseDefinition(base))).toBeNull()
    for (const method of ['cookie', 'get', 'post', 'form']) {
      expect(unsupportedReason(parseDefinition(`${base}login:\n  method: ${method}\n  path: /login\n`))).toBeNull()
    }
  })

  it('refuses a login that names no method or one the engine lacks', () => {
    expect(unsupportedReason(parseDefinition(`${base}login:\n  path: /login\n`))).toMatch(/no method/)
    expect(unsupportedReason(parseDefinition(`${base}login:\n  method: oauth\n`))).toMatch(/oauth/)
  })

  it('refuses a search that uses a template word the engine lacks', () => {
    const odd = base.replace('{{ .Keywords }}', '{{ nosuchfunction .Keywords }}')
    expect(unsupportedReason(parseDefinition(odd))).toMatch(/cannot be built/)
  })

  it('reads a definition that gives one search `path` instead of a `paths` list', () => {
    const single = base.replace('  paths:\n    - path: /s\n', '  path: /s\n')
    const def = parseDefinition(single)
    expect(def.search.paths).toEqual([{ path: '/s' }])
    expect(unsupportedReason(def)).toBeNull()
  })
})
