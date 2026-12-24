import { AUDIO_LANGUAGES } from '@shared/types'
import enFlag from '../assets/flags/en.svg'
import frFlag from '../assets/flags/fr.svg'
import deFlag from '../assets/flags/de.svg'
import nlFlag from '../assets/flags/nl.svg'
import esFlag from '../assets/flags/es.svg'
import itFlag from '../assets/flags/it.svg'

/** Bundled flag images (no emoji). Languages without a flag show their code instead. */
export const LANGUAGE_FLAGS: Record<string, string> = { en: enFlag, fr: frFlag, de: deFlag, nl: nlFlag, es: esFlag, it: itFlag }

/** A language written in itself ("Français", "Deutsch"), whatever language the app is showing. */
export function endonym(code: string): string {
  try {
    const name = new Intl.DisplayNames([code], { type: 'language' }).of(code)
    return name && name !== code ? name.charAt(0).toLocaleUpperCase(code) + name.slice(1) : code.toUpperCase()
  } catch {
    return code.toUpperCase()
  }
}

/** The one order languages appear in, in every picker and list: the app's known languages first, then the rest by code. */
export function orderLanguages<T extends string>(codes: readonly T[]): T[] {
  const rank = (code: string) => {
    const at = (AUDIO_LANGUAGES as readonly string[]).indexOf(code)
    return at === -1 ? AUDIO_LANGUAGES.length : at
  }
  return [...codes].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b))
}

export function LanguageFlag({ code }: { code: string }) {
  const src = LANGUAGE_FLAGS[code]
  return src ? <img className="flag" src={src} alt="" width={24} height={16} /> : <span className="chip kind">{code.toUpperCase()}</span>
}

/** Flag plus the language's own name: how every language is shown to the person. */
export function LanguageLabel({ code }: { code: string }) {
  return (
    <span className="langlabel">
      <LanguageFlag code={code} />
      <span>{endonym(code)}</span>
    </span>
  )
}
