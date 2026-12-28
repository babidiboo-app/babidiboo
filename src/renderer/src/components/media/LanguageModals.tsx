// The windows around Auto's languages (SPEC › Quality for Auto): which languages before the search, the warning
// when a search will probably find nothing, the closest copies when nothing has every must-have, and the copy
// that lacks the subtitles asked for. Each one only answers; GrabScope makes the calls.
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { resolveLanguageRequest } from '@shared/tracks'
import { languageRequestProblem, type AudioLanguage, type AutoLanguages, type ClosestCopy, type ClosestPlan, type ConfirmCopy, type LanguageRequest, type LanguageWarning } from '@shared/types'
import { endonym, orderLanguages } from '../LanguageLabel'
import { SpokenLegend, SpokenTable, SubtitleTable } from '../LanguageTables'
import { formatSize } from './format'
import { leftText, planEpisodeText, planSizeText } from './planText'

/** "English and Français", in the one language order; 'original' (the title's own language, not known) by that name. */
function spokenList(codes: readonly string[], t: TFunction, language: string): string {
  return new Intl.ListFormat(language, { type: 'conjunction' }).format(orderLanguages(codes).map((c) => (c === 'original' ? t('settings:languages.original') : endonym(c))))
}

interface ModalProps {
  id: string
  title: string
  size?: 'narrow' | 'wide'
  /** One question of several in the same window: said above the title. */
  step?: string
  /** `[data-first]` takes the focus again when this changes, unless the person is already on a button. */
  focusKey?: string
  onCancel(): void
  children: ReactNode
}

/** The window frame every question here shares: `#app` inert, `[data-first]` focused, Escape = `onCancel`, focus given back. */
export function Modal({ id, title, size, step, focusKey, onCancel, children }: ModalProps) {
  const root = useRef<HTMLDivElement>(null)
  const cancel = useRef(onCancel)
  cancel.current = onCancel

  useEffect(() => {
    const app = document.getElementById('app')
    app?.setAttribute('inert', '')
    const opener = document.activeElement as HTMLElement | null
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      cancel.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      app?.removeAttribute('inert')
      if (opener?.isConnected) opener.focus()
    }
  }, [])
  // After the effect above, which must see what had the focus before.
  useEffect(() => {
    const dialog = root.current!
    if (document.activeElement !== dialog && dialog.contains(document.activeElement)) return
    ;(dialog.querySelector<HTMLElement>('[data-first]') ?? dialog).focus()
  }, [focusKey])

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div ref={root} className={size ? `win modal ${size}` : 'win modal'} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={id}>
        {step ? <p className="steps3">{step}</p> : null}
        <h2 id={id} className="title">
          {title}
        </h2>
        {children}
      </div>
    </div>,
    document.body
  )
}

interface LanguagesProps {
  info: AutoLanguages
  /** A season: packs holding several seasons are searched too, and only this one is taken from them. */
  season: number | null
  /** Back from a warning or "Change languages": the request the person had, instead of the saved one. */
  request: LanguageRequest | null
  onSearch(request: LanguageRequest): void
  onCancel(): void
}

/**
 * Before every video Auto: the spoken languages and subtitles to look for, filled from Settings › Languages. When
 * the show was last downloaded with other languages, a note says so and switches between those and the settings.
 */
export function LanguagesModal({ info, season, request, onSearch, onCancel }: LanguagesProps) {
  const { t, i18n } = useTranslation()
  const { originalLanguage } = info
  // "Original version" and the title's own language listed apart are one language: one row, a must when either was.
  const resolve = (r: LanguageRequest) => resolveLanguageRequest(r, originalLanguage)
  const mine = resolve(info.mine)
  const previous = info.previous && { ...info.previous, languages: resolve(info.previous.languages) }
  const [which, setWhich] = useState<'previous' | 'mine'>(previous ? 'previous' : 'mine')
  const [req, setReq] = useState<LanguageRequest>(() => (request ? resolve(request) : (previous?.languages ?? mine)))
  const list = (codes: readonly string[]) => spokenList(codes, t, i18n.language)
  const name = (code: string) => (code === 'original' ? (originalLanguage ? endonym(originalLanguage) : t('settings:languages.original')) : endonym(code))

  const pick = (to: 'previous' | 'mine') => {
    setWhich(to)
    setReq(to === 'previous' && previous ? previous.languages : mine)
  }
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (languageRequestProblem(req) === null) onSearch(req)
  }

  return (
    <Modal id="languages-title" title={t('grab.languages.title', { title: info.title })} onCancel={onCancel}>
      <form className="lq" onSubmit={submit}>
        <p className="mute">{originalLanguage ? t('grab.languages.madeIn', { language: endonym(originalLanguage) }) : t('grab.languages.madeInUnknown')}</p>
        {previous ? (
          <div className="note tip lq-prev">
            <p>
              {t(previous.season === null ? 'grab.languages.previousShow' : 'grab.languages.previousSeason', {
                season: previous.season,
                languages: list(previous.languages.audio.map((a) => a.lang)),
                first: name(previous.languages.playsFirst),
                mine: list(mine.audio.map((a) => (a.lang === 'original' && originalLanguage ? originalLanguage : a.lang)))
              })}
            </p>
            <span className="lq-seg">
              <button type="button" aria-pressed={which === 'previous'} onClick={() => pick('previous')}>
                {previous.season === null ? t('grab.languages.sameAsLast') : t('grab.languages.sameAs', { season: previous.season })}
              </button>
              <button type="button" aria-pressed={which === 'mine'} onClick={() => pick('mine')}>
                {t('grab.languages.mine')}
              </button>
            </span>
          </div>
        ) : null}
        <h3 className="lq-h">{t('grab.languages.spoken')}</h3>
        <SpokenTable audio={req.audio} playsFirst={req.playsFirst} originalLanguage={originalLanguage} onChange={(change) => setReq((r) => ({ ...r, ...change }))} />
        <SpokenLegend />
        <h3 className="lq-h">{t('grab.languages.subtitles')}</h3>
        <SubtitleTable subtitles={req.subtitles} onChange={(subtitles) => setReq((r) => ({ ...r, subtitles }))} />
        <p className="legend">{t('grab.languages.subtitlesLegend')}</p>
        {season !== null ? (
          <div className="note lq-pack">
            <p className="mute">{t('grab.languages.packs', { season })}</p>
          </div>
        ) : null}
        <div className="btns end">
          <button type="button" className="btn" onClick={onCancel}>
            {t('actions.cancel')}
          </button>
          <button type="submit" className="btn pri" data-first disabled={languageRequestProblem(req) !== null}>
            {t('grab.languages.search')}
          </button>
        </div>
      </form>
    </Modal>
  )
}

interface UnlikelyProps {
  warning: LanguageWarning
  onBack(): void
  onAnyway(): void
  onSuggestion(): void
}

/** Before searching: the must-have spoken languages asked for will probably find nothing. Fix it in one click, or search anyway. */
export function UnlikelyModal({ warning, onBack, onAnyway, onSuggestion }: UnlikelyProps) {
  const { t, i18n } = useTranslation()
  const list = (codes: readonly string[]) => spokenList(codes, t, i18n.language)
  const relax = list(warning.languages)
  return (
    <Modal id="unlikely-title" title={t('grab.unlikely.title')} size="narrow" onCancel={onBack}>
      <p>{warning.reason === 'many' ? t('grab.unlikely.many', { languages: list([...warning.keep, ...warning.languages]) }) : t('grab.unlikely.rare', { languages: relax })}</p>
      <div className="note tip lq-tip">
        <p>{warning.keep.length > 0 ? t('grab.unlikely.suggestion', { keep: list(warning.keep), relax }) : t('grab.unlikely.suggestionAlone', { relax })}</p>
      </div>
      <div className="btns end">
        <button type="button" className="btn" onClick={onBack}>
          {t('grab.unlikely.back')}
        </button>
        <button type="button" className="btn" onClick={onAnyway}>
          {t('grab.unlikely.anyway')}
        </button>
        <button type="button" className="btn pri" data-first onClick={onSuggestion}>
          {t('grab.unlikely.useSuggestion')}
        </button>
      </div>
    </Modal>
  )
}

interface ClosestProps {
  title: string
  /** The must-have spoken languages asked for. */
  musts: string[]
  copies: ClosestCopy[]
  /** A film: the language guess says "the film was made in it" rather than "the show". */
  film: boolean
  onTake(id: string): void
  onChangeLanguages(): void
  onCancel(): void
}

/** What a copy speaks in one line: its languages, or "Not stated" with the likely one and why. */
function spokenLine(copy: ConfirmCopy, film: boolean, t: TFunction, language: string): { said: string; guess: string | null } {
  if (copy.languages && copy.languages.length > 0) return { said: spokenList(copy.languages, t, language), guess: null }
  const guess = copy.languageGuess?.[0]
  if (!guess) return { said: t('interactive:lang.notStated'), guess: null }
  const why = guess.reasons.map((r) =>
    r === 'original'
      ? t(film ? 'interactive:lang.why.originalFilm' : 'interactive:lang.why.originalShow')
      : r === 'site'
        ? t('interactive:lang.why.site', { site: copy.site, language: endonym(guess.lang) })
        : t(r === 'dual' ? 'interactive:lang.why.dual' : 'interactive:lang.why.multi', { original: t('interactive:lang.theOriginal') })
  )
  return { said: t('interactive:lang.notStated'), guess: [t('interactive:lang.probably', { language: endonym(guess.lang) }), ...why].join(' · ') }
}

/** One choice among the closest copies, in lines. */
interface ClosestText {
  name: string
  /** The likely language, sizes and site. */
  facts: string[]
  /** What it lacks. */
  lacks: string[]
}

function closestCopyText({ copy, missing, left }: Extract<ClosestCopy, { copy: ConfirmCopy }>, film: boolean, t: TFunction, language: string): ClosestText {
  const { said, guess } = spokenLine(copy, film, t, language)
  const size = copy.sizeBytes === null ? null : formatSize(copy.sizeBytes, language)
  const without = leftText(left, 'copy', t)
  return {
    name: t('grab.closest.copy', { languages: said, quality: copy.qualityLabel }),
    facts: [...(guess ? [guess] : []), [size, copy.site].filter((f) => !!f).join(' · ')],
    lacks: [...orderLanguages(missing).map((code) => t('grab.closest.noVoices', { language: endonym(code) })), ...(without ? [without] : [])]
  }
}

/** Several copies taken together: only what is true of them all, or of how many. */
function closestPlanText(plan: ClosestPlan, t: TFunction, language: string): ClosestText {
  const quality = new Intl.ListFormat(language, { type: 'conjunction' }).format(plan.qualities)
  const [first] = plan.spoken
  const name =
    plan.spoken.length === 1
      ? t('grab.closest.copy', { languages: first?.languages ? spokenList(first.languages, t, language) : t('interactive:lang.notStated'), quality })
      : `${plan.spoken
          .map(({ languages, copies }) => (languages ? t('grab.closest.planSpoken', { copies, languages: spokenList(languages, t, language) }) : t('grab.nearMiss.planUnstated', { copies })))
          .join(', ')} · ${quality}`
  const perEpisode = planEpisodeText(plan, t, language)
  const without = leftText(plan.left, 'plan', t)
  const lacking = new Map(plan.missing.map((m) => [m.language, m.copies]))
  return {
    name,
    facts: [...(plan.guess ? [t('interactive:lang.probably', { language: endonym(plan.guess) })] : []), planSizeText(plan, t, language), ...(perEpisode ? [perEpisode] : [])],
    lacks: [
      ...orderLanguages([...lacking.keys()]).map((code) => {
        const count = lacking.get(code)!
        return count === plan.copies ? t('grab.closest.noVoices', { language: endonym(code) }) : t('grab.closest.planNoVoices', { count, language: endonym(code) })
      }),
      ...(without ? [without] : [])
    ]
  }
}

/** No copy has every must-have spoken language: the closest ones found, best first, each saying what it lacks. */
export function ClosestModal({ title, musts, copies, film, onTake, onChangeLanguages, onCancel }: ClosestProps) {
  const { t, i18n } = useTranslation()
  return (
    <Modal id="closest-title" title={t('grab.closest.title')} onCancel={onCancel}>
      <p className="mute">{t('grab.closest.lede', { title, languages: spokenList(musts, t, i18n.language) })}</p>
      <h3 className="lq-h">{t('grab.closest.heading')}</h3>
      <div className="sug">
        {copies.map((choice, i) => {
          const { name, facts, lacks } = 'plan' in choice ? closestPlanText(choice.plan, t, i18n.language) : closestCopyText(choice, film, t, i18n.language)
          return (
            <button key={choice.id} type="button" className="ch" data-first={i === 0 ? '' : undefined} onClick={() => onTake(choice.id)}>
              <span className="t">
                <span className="nm">{name}</span>
                {facts.map((line) => (
                  <span key={line} className="sub mute">
                    {line}
                  </span>
                ))}
                {lacks.map((line) => (
                  <span key={line} className="miss2">
                    {line}
                  </span>
                ))}
              </span>
              {i === 0 ? <span className="chip best">{t('grab.closest.best')}</span> : null}
            </button>
          )
        })}
      </div>
      <div className="btns end">
        <button type="button" className="btn" onClick={onCancel}>
          {t('actions.cancel')}
        </button>
        <button type="button" className="btn" onClick={onChangeLanguages}>
          {t('grab.closest.change')}
        </button>
      </div>
    </Modal>
  )
}

interface SubtitlesProps {
  title: string
  copy: ConfirmCopy
  missing: AudioLanguage[]
  onOthers(): void
  onWithout(): void
  onCancel(): void
}

/** The best copy has every spoken language asked for but not the subtitles, and no copy found has them: ask once. */
export function SubtitlesModal({ title, copy, missing, onOthers, onWithout, onCancel }: SubtitlesProps) {
  const { t, i18n } = useTranslation()
  const languages = spokenList(missing, t, i18n.language)
  return (
    <Modal id="subtitles-title" title={t('grab.subtitles.title', { languages })} size="narrow" onCancel={onCancel}>
      <p>{t('grab.subtitles.text', { title, quality: copy.qualityLabel, languages })}</p>
      <div className="btns end">
        <button type="button" className="btn" onClick={onOthers}>
          {t('grab.subtitles.others')}
        </button>
        <button type="button" className="btn pri" data-first onClick={onWithout}>
          {t('grab.subtitles.without')}
        </button>
      </div>
    </Modal>
  )
}
