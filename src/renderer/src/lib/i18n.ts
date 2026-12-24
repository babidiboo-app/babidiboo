import { createInstance, type i18n as I18n } from 'i18next'
import { initReactI18next } from 'react-i18next'
import { DEFAULT_NAMESPACE, FALLBACK_LANGUAGE, resources } from '@shared/i18n/resources'
import type { Language } from '@shared/types'

/** Synchronous init: every translation is bundled, so the first render is already translated. */
export function createI18n(language: Language): I18n {
  const i18n = createInstance()
  void i18n.use(initReactI18next).init({
    resources,
    lng: language,
    fallbackLng: FALLBACK_LANGUAGE,
    defaultNS: DEFAULT_NAMESPACE,
    ns: Object.keys(resources[FALLBACK_LANGUAGE] ?? {}),
    initAsync: false,
    interpolation: { escapeValue: false },
    react: { useSuspense: false }
  })
  return i18n
}
