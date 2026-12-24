// Port of parse-torrent-title 3.0.1 (MIT); license notice in ./parser.ts.
import { addDefaults } from './handlers'
import { Parser } from './parser'
import type { ParserResult } from './parser'

export { Parser, addDefaults }
export type { ParserResult, RawParserResult, ParserOptions, Handler } from './parser'

const defaultParser = new Parser()
addDefaults(defaultParser)

export const parse = (title: string): ParserResult => defaultParser.parse(title)
