// Settings › Languages (SPEC › Audio language, Keeping only some languages): the spoken languages and subtitles every
// download starts from, whether Auto asks first, and what happens to extra languages in a finished download.
import { useTranslation } from 'react-i18next'
import { EXTRA_LANGUAGE_CHOICES } from '@shared/types'
import { SpokenLegend, SpokenTable, SubtitleTable } from '../../../components/LanguageTables'
import { Group } from './Group'
import { SwitchRow } from './SwitchRow'
import type { SectionProps } from './types'

/** The spoken-language table; also the setup wizard's Spoken languages page (bare). */
export function SpokenSection({ settings, onPatch, bare }: SectionProps) {
  const { t } = useTranslation('settings')
  const { audio, playsFirst } = settings.languages
  return (
    <Group title={t('languages.spoken.title')} bare={bare}>
      {bare ? null : <p className="help">{t('languages.spoken.help')}</p>}
      <SpokenTable audio={audio} playsFirst={playsFirst} onChange={(change) => onPatch({ languages: change })} />
      <SpokenLegend />
    </Group>
  )
}

export function SubtitlesSection({ settings, onPatch }: SectionProps) {
  const { t } = useTranslation('settings')
  return (
    <Group title={t('languages.subtitles.title')}>
      <p className="help">{t('languages.subtitles.help')}</p>
      <SubtitleTable subtitles={settings.languages.subtitles} onChange={(subtitles) => onPatch({ languages: { subtitles } })} />
    </Group>
  )
}

export function AskBeforeAutoSection({ settings, onPatch }: SectionProps) {
  const { t } = useTranslation('settings')
  return (
    <Group title={t('languages.ask.title')}>
      <SwitchRow
        label={t('languages.ask.label')}
        tip={t('languages.ask.tip')}
        checked={settings.languages.askBeforeAuto}
        onChange={(askBeforeAuto) => onPatch({ languages: { askBeforeAuto } })}
      />
      <p className="help">{t('languages.ask.help')}</p>
    </Group>
  )
}

export function ExtraLanguagesSection({ settings, onPatch }: SectionProps) {
  const { t } = useTranslation('settings')
  return (
    <Group title={t('languages.extra.title')}>
      <div role="radiogroup" aria-label={t('languages.extra.title')}>
        {EXTRA_LANGUAGE_CHOICES.map((choice) => (
          <label className="opt2" key={choice}>
            <input
              type="radio"
              name="extra-languages"
              value={choice}
              checked={settings.languages.extraLanguages === choice}
              onChange={() => onPatch({ languages: { extraLanguages: choice } })}
            />
            <span className="t">
              <b>{t(`languages.extra.${choice}`)}</b>
              <small>{t(`languages.extra.${choice}Sub`)}</small>
            </span>
          </label>
        ))}
      </div>
    </Group>
  )
}
