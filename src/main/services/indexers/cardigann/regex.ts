// Cardigann patterns are .NET regular expressions. This turns the ones sites actually use into a
// JavaScript RegExp: leading inline flags ((?i), (?s), (?m)), \A \Z \z anchors, \p{..} classes
// (including .NET's named blocks such as \p{IsCJKUnifiedIdeographs}).
const BLOCKS: Record<string, string> = {
  IsCJKUnifiedIdeographs: 'Script=Han',
  IsCyrillic: 'Script=Cyrillic',
  IsGreek: 'Script=Greek',
  IsHiragana: 'Script=Hiragana',
  IsKatakana: 'Script=Katakana',
  IsHangulSyllables: 'Script=Hangul'
}
const cache = new Map<string, RegExp>()

export function toJsRegExp(pattern: string, flags = 'g'): RegExp {
  const key = `${flags}/${pattern}`
  const hit = cache.get(key)
  if (hit) {
    hit.lastIndex = 0
    return hit
  }
  let source = pattern
  let all = flags
  const inline = /^\(\?([imsx]+)\)/.exec(source)
  if (inline) {
    source = source.slice(inline[0].length)
    for (const flag of inline[1]!) if (flag !== 'x' && !all.includes(flag)) all += flag
  }
  source = source.replace(/\\p\{(Is\w+)\}/g, (whole, name: string) => (BLOCKS[name] ? `\\p{${BLOCKS[name]}}` : whole))
  source = source.replace(/\\A/g, '^').replace(/\\[Zz]/g, '$')
  if (/\\p\{/i.test(source) && !all.includes('u')) all += 'u'
  const compiled = new RegExp(source, all)
  if (cache.size > 2000) cache.clear()
  cache.set(key, compiled)
  return compiled
}
