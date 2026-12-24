// What the browser says about an <img> the moment React attaches it (jsdom never loads pictures).
import { afterEach } from 'vitest'

const proto = HTMLImageElement.prototype
const fields = ['complete', 'naturalWidth', 'naturalHeight'] as const
const original = Object.fromEntries(fields.map((name) => [name, Object.getOwnPropertyDescriptor(proto, name)]))

/** Every <img> reports this until the test ends; the height defaults to the width. */
export function browserSays(complete: boolean, naturalWidth: number, naturalHeight = naturalWidth): void {
  const values = { complete, naturalWidth, naturalHeight }
  for (const name of fields) Object.defineProperty(proto, name, { configurable: true, get: () => values[name] })
}

afterEach(() => {
  for (const name of fields) {
    const descriptor = original[name]
    if (descriptor) Object.defineProperty(proto, name, descriptor)
    else delete (proto as unknown as Record<string, unknown>)[name]
  }
})
