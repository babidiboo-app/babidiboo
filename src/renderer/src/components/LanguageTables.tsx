// The two language tables (SPEC › Audio language): the spoken languages a download is for, each must-have or
// nice-to-have, exactly one playing first; and the subtitles preferred, which are never required. Controlled: the
// caller holds the request and gets back only what changed. Used by Settings › Languages, the setup wizard and the
// window Auto opens before it searches.
import { useId, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AUDIO_LANGUAGES,
  LANGUAGE_NEEDS,
  type AudioLanguage,
  type AudioPreference,
  type LanguageRequest,
  type SpokenLanguage
} from '@shared/types'
import { endonym, LanguageLabel, orderLanguages } from './LanguageLabel'
import { PixelIcon } from './PixelIcon'
import './LanguageTables.css'

type SpokenChange = Partial<Pick<LanguageRequest, 'audio' | 'playsFirst'>>

interface SpokenProps {
  audio: SpokenLanguage[]
  playsFirst: AudioPreference
  /** The language the film or show was made in, when known: the 'original' row then shows it. */
  originalLanguage?: string | null
  onChange(change: SpokenChange): void
}

/** The spoken languages not listed yet, in the one order languages appear in; 'original' first. */
function addableSpoken(audio: SpokenLanguage[], originalLanguage: string | null): AudioPreference[] {
  const listed = new Set<string>(audio.map((a) => a.lang))
  // A known original and its own code are the same language: never offer the one when the other is listed.
  if (originalLanguage && listed.has('original')) listed.add(originalLanguage)
  if (originalLanguage && listed.has(originalLanguage)) listed.add('original')
  const codes = orderLanguages(AUDIO_LANGUAGES.filter((code) => !listed.has(code)))
  return listed.has('original') ? codes : ['original', ...codes]
}

/** An inline list under the Add button (never a second window, so it also works inside one). */
function AddList<T extends string>({ label, choices, render, onPick }: { label: string; choices: T[]; render(code: T): ReactNode; onPick(code: T): void }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  if (choices.length === 0) return null
  return (
    <div className="ltab-add">
      <button type="button" className="btn sm" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
        + {label}
      </button>
      {open ? (
        <ul id={id} className="ltab-pick" aria-label={label}>
          {choices.map((code) => (
            <li key={code}>
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setOpen(false)
                  onPick(code)
                }}
              >
                {render(code)}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}

function RemoveButton({ name, onClick }: { name: string; onClick(): void }) {
  const { t } = useTranslation('settings')
  return (
    <button type="button" className="btn ib sm ltab-rm" aria-label={t('languages.remove', { language: name })} data-tip={t('languages.remove', { language: name })} onClick={onClick}>
      <PixelIcon name="cross" size={12} />
    </button>
  )
}

export function SpokenTable({ audio, playsFirst, originalLanguage = null, onChange }: SpokenProps) {
  const { t } = useTranslation('settings')
  const group = useId()

  /** How a row is named in labels read aloud. */
  const nameOf = (lang: AudioPreference) =>
    lang !== 'original' ? endonym(lang) : originalLanguage ? `${endonym(originalLanguage)} (${t('languages.originalTag')})` : t('languages.original')

  const label = (lang: AudioPreference) => {
    if (lang === 'original' && !originalLanguage)
      return (
        <span className="ltab-nm">
          <span className="flag txt">{t('languages.origShort')}</span>
          <span>{t('languages.original')}</span>
          <small>{t('languages.originalSub')}</small>
        </span>
      )
    const code = lang === 'original' ? originalLanguage! : lang
    return (
      <span className="ltab-nm">
        <LanguageLabel code={code} />
        {code === originalLanguage ? <small>{t('languages.originalTag')}</small> : null}
      </span>
    )
  }

  const remove = (lang: AudioPreference) => {
    const rest = audio.filter((a) => a.lang !== lang)
    onChange(lang === playsFirst ? { audio: rest, playsFirst: rest[0]!.lang } : { audio: rest })
  }
  const setNeed = (lang: AudioPreference, need: SpokenLanguage['need']) =>
    onChange({ audio: audio.map((a) => (a.lang === lang ? { ...a, need } : a)) })

  return (
    <div className="ltab">
      <div className="ltab-h" aria-hidden="true">
        <span>{t('languages.table.language')}</span>
        <span className="pf">{t('languages.playsFirst')}</span>
        <span className="ltab-infile">{t('languages.table.inFile')}</span>
        <span className="ltab-rm" />
      </div>
      <ul className="ltab-rows" aria-label={t('languages.spoken.title')}>
        {audio.map(({ lang, need }) => (
          <li key={lang} className={lang === playsFirst ? 'ltab-r first' : 'ltab-r'}>
            {label(lang)}
            <span className="pf">
              <input
                type="radio"
                name={`plays-first-${group}`}
                value={lang}
                checked={lang === playsFirst}
                aria-label={t('languages.playsFirstLabel', { language: nameOf(lang) })}
                data-tip={t('languages.legend.playsFirstText')}
                onChange={() => onChange({ playsFirst: lang })}
              />
            </span>
            <span className="ltab-need" role="group" aria-label={t('languages.needLabel', { language: nameOf(lang) })}>
              {LANGUAGE_NEEDS.map((choice) => (
                <button
                  key={choice}
                  type="button"
                  aria-pressed={need === choice}
                  data-tip={t(`languages.legend.${choice}Text`)}
                  onClick={() => need !== choice && setNeed(lang, choice)}
                >
                  {t(`languages.${choice}`)}
                </button>
              ))}
            </span>
            {audio.length > 1 ? <RemoveButton name={nameOf(lang)} onClick={() => remove(lang)} /> : <span className="ltab-rm" />}
          </li>
        ))}
      </ul>
      <AddList
        label={t('languages.addSpoken')}
        choices={addableSpoken(audio, originalLanguage)}
        render={(lang) => (lang === 'original' ? <span className="langlabel"><span className="flag txt">{t('languages.origShort')}</span><span>{t('languages.original')}</span></span> : <LanguageLabel code={lang} />)}
        onPick={(lang) => onChange({ audio: [...audio, { lang, need: 'nice' }] })}
      />
    </div>
  )
}

/** What Must have, Nice to have and Plays first mean, under the spoken table. */
export function SpokenLegend() {
  const { t } = useTranslation('settings')
  return (
    <p className="legend">
      <b>{t('languages.playsFirst')}</b>: {t('languages.legend.playsFirstText')}
      <br />
      <b>{t('languages.must')}</b>: {t('languages.legend.mustText')}
      <br />
      <b>{t('languages.nice')}</b>: {t('languages.legend.niceText')}
    </p>
  )
}

interface SubtitleProps {
  subtitles: AudioLanguage[]
  onChange(subtitles: AudioLanguage[]): void
}

export function SubtitleTable({ subtitles, onChange }: SubtitleProps) {
  const { t } = useTranslation('settings')
  return (
    <div className="ltab subs">
      {subtitles.length === 0 ? (
        <p className="help">{t('languages.subtitles.none')}</p>
      ) : (
        <ul className="ltab-rows" aria-label={t('languages.subtitles.title')}>
          {subtitles.map((code) => (
            <li key={code} className="ltab-r">
              <span className="ltab-nm">
                <LanguageLabel code={code} />
              </span>
              <RemoveButton name={endonym(code)} onClick={() => onChange(subtitles.filter((s) => s !== code))} />
            </li>
          ))}
        </ul>
      )}
      <AddList
        label={t('languages.addSubtitles')}
        choices={orderLanguages(AUDIO_LANGUAGES.filter((code) => !subtitles.includes(code)))}
        render={(code) => <LanguageLabel code={code} />}
        onPick={(code) => onChange([...subtitles, code])}
      />
    </div>
  )
}
