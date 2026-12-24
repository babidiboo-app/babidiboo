// What Auto does when its best video copy does not state its video format. Settings › Quality; a remembered answer from the
// choice window shows up here, and "Ask me each time" turns the window back on.
import { useTranslation } from 'react-i18next'
import { UNSURE_CHOICES, type UnsureChoice } from '@shared/types'
import type { SectionProps } from './types'

export function UnsurePicker({ settings, onPatch }: Pick<SectionProps, 'settings' | 'onPatch'>) {
  const { t } = useTranslation('settings')
  const value = settings.quality.unsure
  return (
    <div role="radiogroup" aria-label={t('quality.unsure.label')}>
      {UNSURE_CHOICES.map((choice: UnsureChoice) => (
        <label className="opt2" key={choice} data-tip={t(`tips.unsure.${choice}`)}>
          <input type="radio" name="unsure-choice" value={choice} checked={value === choice} onChange={() => onPatch({ quality: { unsure: choice } })} />
          <span className="t">
            <b>{t(`quality.unsure.${choice}`)}</b>
            <small>{t(`quality.unsure.${choice}Sub`)}</small>
          </span>
        </label>
      ))}
    </div>
  )
}
