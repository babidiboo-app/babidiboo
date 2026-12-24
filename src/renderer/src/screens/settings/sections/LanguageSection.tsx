import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { LANGUAGES, type Language } from '@shared/types'
import enFlag from '../../../assets/flags/en.svg'
import frFlag from '../../../assets/flags/fr.svg'
import deFlag from '../../../assets/flags/de.svg'
import nlFlag from '../../../assets/flags/nl.svg'
import { Modal } from '../Modal'
import { Group } from './Group'

/** Bundled flag images (no emoji). Languages without a flag show their code instead. */
export const FLAGS: Record<string, string> = { en: enFlag, fr: frFlag, de: deFlag, nl: nlFlag }

/** Each language is always written in itself, whatever language the app is showing. */
export const LANGUAGE_NAMES: Record<Language, string> = { en: 'English', fr: 'Français', de: 'Deutsch', nl: 'Nederlands' }

export function Flag({ code, label }: { code: string; label: string }) {
  const src = FLAGS[code]
  return src ? <img className="flag" src={src} alt={label} width={24} height={16} /> : <span className="chip kind">{code}</span>
}

interface Props {
  value: Language
  onPick(language: Language): void
  bare?: boolean
}

/** One button with the current language and its flag; the list lives in a window that scrolls. */
export function LanguageSection({ value, onPick, bare }: Props) {
  const { t } = useTranslation('settings')
  const [open, setOpen] = useState(false)
  return (
    <Group title={t('language.title')} bare={bare}>
      {bare ? null : <p className="help">{t('language.help')}</p>}
      <button
        type="button"
        className="btn langbtn"
        aria-haspopup="dialog"
        aria-label={t('language.title')}
        data-tip={t('tips.language')}
        onClick={() => setOpen(true)}
      >
        <Flag code={value} label="" />
        <span>{LANGUAGE_NAMES[value]}</span>
        <span aria-hidden="true">&#9662;</span>
      </button>
      {open ? (
        <Modal title={t('language.title')} text={t('language.pickText')} onClose={() => setOpen(false)}>
          <div className="chs scroll">
            {LANGUAGES.map((code) => (
              <button
                key={code}
                type="button"
                className={code === value ? 'ch on' : 'ch'}
                data-autofocus={code === value ? '' : undefined}
                onClick={() => {
                  setOpen(false)
                  if (code !== value) onPick(code)
                }}
              >
                <span className="cur" />
                <span className="nm">
                  <Flag code={code} label="" />
                  {LANGUAGE_NAMES[code]}
                </span>
                {code === value ? <span className="sub mute">{t('language.current')}</span> : null}
              </button>
            ))}
          </div>
          <div className="btns end">
            <button type="button" className="btn" onClick={() => setOpen(false)}>
              {t('cancel')}
            </button>
          </div>
        </Modal>
      ) : null}
    </Group>
  )
}
