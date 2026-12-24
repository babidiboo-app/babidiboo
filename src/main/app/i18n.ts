// Translations for the few texts main shows itself (tray menu, folder picker title, OS
// notifications). Same files as the renderer; language follows settings.language.
import { createInstance, type TFunction } from 'i18next'
import { DEFAULT_NAMESPACE, FALLBACK_LANGUAGE, resources } from '@shared/i18n/resources'
import type { Language } from '@shared/types'

export function createMainTranslator(language: Language): TFunction {
  const i18n = createInstance()
  void i18n.init({
    resources,
    lng: language,
    fallbackLng: FALLBACK_LANGUAGE,
    defaultNS: DEFAULT_NAMESPACE,
    ns: Object.keys(resources[FALLBACK_LANGUAGE] ?? {}),
    initAsync: false,
    interpolation: { escapeValue: false }
  })
  return i18n.t
}
