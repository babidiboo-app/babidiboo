import { useTranslation } from 'react-i18next'
import { Group } from './Group'
import type { SectionProps } from './types'

/** "Titles and posters": the original ones (default) or everything in the app language. */
export function TitlesSection({ settings, onPatch }: Pick<SectionProps, 'settings' | 'onPatch'>) {
  const { t } = useTranslation('settings')
  const choices = [
    { key: 'original', value: true },
    { key: 'ui', value: false }
  ] as const
  return (
    <Group title={t('titles.title')}>
      <div role="radiogroup" aria-label={t('titles.title')}>
        {choices.map(({ key, value }) => (
          <label className="opt2" key={key} data-tip={t(`tips.titles.${key}`)}>
            <input
              type="radio"
              name="titles"
              value={key}
              checked={settings.originalTitles === value}
              onChange={() => onPatch({ originalTitles: value })}
            />
            <span className="t">
              <b>{t(`titles.${key}`)}</b>
              <small>{t(`titles.${key}Sub`)}</small>
            </span>
          </label>
        ))}
      </div>
    </Group>
  )
}
