// Port of parse-torrent-title 3.0.1 (MIT), to TypeScript.
//
// MIT License
//
// Copyright (c) 2018 Clément Escolano
//
// Permission is hereby granted, free of charge, to any person obtaining a copy
// of this software and associated documentation files (the "Software"), to deal
// in the Software without restriction, including without limitation the rights
// to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
// copies of the Software, and to permit persons to whom the Software is
// furnished to do so, subject to the following conditions:
//
// The above copyright notice and this permission notice shall be included in all
// copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
// IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
// FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
// AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
// LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
// OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
// SOFTWARE.

export interface RawParserResult {
  year?: number
  resolution?: string
  extended?: boolean
  unrated?: boolean
  extras?: boolean
  theatrical?: boolean
  uncut?: boolean
  openmatte?: boolean
  directorscut?: boolean
  imax?: boolean
  proper?: boolean
  repack?: boolean
  internal?: boolean
  hybrid?: boolean
  convert?: boolean
  hardcoded?: boolean
  remux?: boolean
  retail?: boolean
  criterion?: boolean
  remastered?: boolean
  region?: string
  container?: string
  source?: string
  service?: string
  color?: string
  codec?: string
  audio?: string
  samplerate?: number
  channels?: number | string
  bitdepth?: number
  downscaled?: string
  encoder?: string
  group?: string
  season?: number
  episode?: number
  language?: string
  // Companion `<name>list` arrays appear when several handlers matched different values.
  yearlist?: number[]
  resolutionlist?: string[]
  sourcelist?: string[]
  servicelist?: string[]
  codeclist?: string[]
  colorlist?: string[]
  audiolist?: string[]
  channelslist?: (number | string)[]
  seasonlist?: number[]
  episodelist?: number[]
  languagelist?: string[]
  containerlist?: string[]
  regionlist?: string[]
  grouplist?: string[]
  encoderlist?: string[]
  bitdepthlist?: number[]
  sampleratelist?: number[]
  downscaledlist?: string[]
}

export type ParserResult = RawParserResult & { title: string }

type Bag = Record<string, unknown>

export interface ParserOptions {
  skipIfAlreadyFound?: boolean
  /** "lowercase" | "boolean" | "integer" | "float"; anything else (incl. "uppercase") keeps the match as is. */
  type?: string
  value?: string | number
}

/** Returns the match index, or null/undefined when nothing matched. */
export type Handler = (input: { title: string; result: Bag }) => number | null | undefined

function extendOptions(options: ParserOptions = {}): Required<Pick<ParserOptions, 'skipIfAlreadyFound' | 'type'>> & ParserOptions {
  return {
    ...options,
    skipIfAlreadyFound: options.skipIfAlreadyFound || false,
    type: options.type || 'string'
  }
}

function transformerFor(type: string): (input: string) => unknown {
  const lower = type.toLowerCase()
  if (lower === 'lowercase') return (input) => input.toLowerCase()
  if (lower.slice(0, 4) === 'bool') return () => true
  if (lower.slice(0, 3) === 'int') return (input) => parseInt(input, 10)
  if (lower.slice(0, 5) === 'float') return (input) => parseFloat(input)
  return (input) => input
}

function createHandlerFromRegExp(name: string, regExp: RegExp, rawOptions?: ParserOptions): Handler {
  const options = extendOptions(rawOptions)
  const transformer = transformerFor(options.type)

  return ({ title, result }) => {
    if (result[name] && options.skipIfAlreadyFound) return null

    const match = regExp.exec(title)
    const [rawMatch, cleanMatch] = match ?? []

    if (match && rawMatch) {
      const value = options.value || transformer(cleanMatch || rawMatch)
      if (!options.skipIfAlreadyFound && name in result && result[name] !== value) {
        const listName = `${name}list`
        result[listName] = [...new Set([...((result[listName] as unknown[] | undefined) ?? []), result[name], value])]
      }
      if (!(name in result)) result[name] = value
      return match.index
    }

    return null
  }
}

function cleanTitle(rawTitle: string): string {
  let cleanedTitle = rawTitle.replace(/^\.+|\.+$/g, '')

  if (cleanedTitle.indexOf(' ') === -1 && cleanedTitle.indexOf('.') !== -1) {
    cleanedTitle = cleanedTitle.replace(/\./g, ' ')
  }

  cleanedTitle = cleanedTitle.replace(/_/g, ' ')
  cleanedTitle = cleanedTitle.replace(/([(_]|- )$/, '').trim()

  return cleanedTitle
}

export class Parser {
  private readonly handlers: Handler[] = []

  addHandler(handler: Handler): void
  addHandler(handlerName: string, handler: RegExp, options?: ParserOptions): void
  addHandler(handlerName: string, handler: Handler): void
  addHandler(first: string | Handler, second?: RegExp | Handler, options?: ParserOptions): void {
    if (typeof first === 'function' && second === undefined) {
      this.handlers.push(first)
    } else if (typeof first === 'string' && second instanceof RegExp) {
      this.handlers.push(createHandlerFromRegExp(first, second, options))
    } else if (typeof first === 'string' && typeof second === 'function') {
      this.handlers.push(second)
    } else {
      throw new Error(`Handler for ${String(first)} should be a RegExp or a function. Got: ${typeof second}`)
    }
  }

  parse(title: string): ParserResult {
    const result: Bag = {}
    let endOfTitle = title.length

    for (const handler of this.handlers) {
      const matchIndex = handler({ title, result })

      if (matchIndex && matchIndex < endOfTitle) {
        endOfTitle = matchIndex
      }
    }

    result.title = cleanTitle(title.slice(0, endOfTitle))

    return result as unknown as ParserResult
  }
}
