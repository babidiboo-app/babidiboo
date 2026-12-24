import { describe, expect, it } from 'vitest'
import { renderTemplate, TemplateError, truthy } from './template'

const vars = {
  '.Config.apikey': 'k3y',
  '.Config.sort': 'seeders',
  '.Keywords': 'the bear & co',
  '.Categories': ['2000', '2040'],
  '.Query.Season': null,
  '.True': 'True',
  '.False': null
}

describe('renderTemplate', () => {
  it('substitutes variables and keeps literal text', () => {
    expect(renderTemplate('/api?key={{ .Config.apikey }}&s={{ .Config.sort }}', vars)).toBe('/api?key=k3y&s=seeders')
  })

  it('escapes substituted values only, not the surrounding text', () => {
    expect(renderTemplate('/search/{{ .Keywords }}/ a b', vars, { escape: encodeURIComponent })).toBe('/search/the%20bear%20%26%20co/ a b')
  })

  it('renders a missing or null variable as empty', () => {
    expect(renderTemplate('[{{ .Query.Season }}][{{ .Config.nothing }}]', vars)).toBe('[][]')
  })

  it('takes the if / else if / else branch that holds', () => {
    const t = '{{ if .Query.Season }}season{{ else if .Config.apikey }}key{{ else }}none{{ end }}'
    expect(renderTemplate(t, vars)).toBe('key')
    expect(renderTemplate(t, { ...vars, '.Query.Season': '2' })).toBe('season')
    expect(renderTemplate(t, {})).toBe('none')
  })

  it('walks lists with range, with index and element', () => {
    expect(renderTemplate('{{ range .Categories }}[{{ . }}]{{ end }}', vars)).toBe('[2000][2040]')
    expect(renderTemplate('{{ range $i, $c := .Categories }}{{ $i }}={{ $c }};{{ end }}', vars)).toBe('0=2000;1=2040;')
  })

  it('evaluates and / or / not / eq / ne / join / re_replace', () => {
    expect(renderTemplate('{{ if and .Config.apikey .Keywords }}y{{ end }}', vars)).toBe('y')
    expect(renderTemplate('{{ if or .Query.Season .Config.apikey }}y{{ end }}', vars)).toBe('y')
    expect(renderTemplate('{{ if not .Query.Season }}y{{ end }}', vars)).toBe('y')
    expect(renderTemplate('{{ if eq .Config.sort "seeders" }}y{{ end }}', vars)).toBe('y')
    expect(renderTemplate('{{ if ne .Config.sort "seeders" }}y{{ else }}n{{ end }}', vars)).toBe('n')
    expect(renderTemplate('{{ join .Categories "," }}', vars)).toBe('2000,2040')
    expect(renderTemplate('{{ re_replace .Keywords "[^a-z]+" "-" }}', vars)).toBe('the-bear-co')
  })

  it('refuses a template that is malformed or calls an unknown function', () => {
    expect(() => renderTemplate('{{ if .Config.apikey }}never closed', vars)).toThrow(TemplateError)
    expect(() => renderTemplate('{{ shell "rm" }}', vars)).toThrow(TemplateError)
  })
})

describe('truthy', () => {
  it('follows Go template emptiness', () => {
    expect(truthy(null)).toBe(false)
    expect(truthy('  ')).toBe(false)
    expect(truthy([])).toBe(false)
    expect(truthy('0')).toBe(true)
    expect(truthy(['a'])).toBe(true)
  })
})
