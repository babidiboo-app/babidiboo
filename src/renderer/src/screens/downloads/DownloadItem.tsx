import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import type { DownloadRow } from '@shared/types'
import { endonym, orderLanguages } from '../../components/LanguageLabel'
import { Poster } from '../../components/media'
import { PixelIcon, type PixelIconName } from '../../components/PixelIcon'
import { failureText, formatEta, formatSpeed, giveUpText, isIndeterminate, languageList, percent, stageText } from '../../lib/downloadText'
import { useSecondsLeft } from '../../lib/useSecondsLeft'
import { IconButton } from './IconButton'

export interface RowActions {
  pause(id: number): void
  resume(id: number): void
  cancel(id: number): void
  retry(id: number): void
  openFolder(id: number): void
  clear(id: number): void
  /** Opens the languages window of a row waiting for that choice now. */
  chooseLanguages(id: number): void
  /** Answers a hand-picked copy with broken timestamps: move on to the next copy, or keep it and re-encode it. */
  answerCopy(id: number, answer: 'switch' | 'keep'): void
  /** Opens the login window of the rows waiting for it: one answer serves them all. */
  answerLogin(): void
}

const MEDIA_ICON: Record<DownloadRow['media'], PixelIconName> = { movie: 'movies', tv: 'tv', music: 'music', book: 'books' }
/** CSS hooks of the Quest Stone skin (.s-<Word>, .state.<Word>). */
const WORD = { downloading: 'Downloading', waiting: 'Waiting', paused: 'Paused', done: 'Done', failed: 'Failed' } as const
/** The language step's look: busy while the app works, grey (like a pause) while it waits for the person. */
const STEP_WORD = { checking: 'Downloading', offer: 'Paused', working: 'Downloading' } as const
/** Thumbnail height; the box is a 2:3 poster for movies and TV, a square cover for music, centred in a slot as wide as a cover so every title and bar lines up. */
const THUMB_HEIGHT = 66

/**
 * One grab: its poster or cover (a grey box when there is none), title, progress bar, what it is doing
 * right now and the buttons that make sense for that.
 * A stage with nothing to measure (searching, getting the link, connecting, preparing, moving) gets
 * a bar that is visibly busy and no percentage, never a frozen 0 %. While a copy waits for its first byte
 * the row says when it moves on to another copy. The debrid service's half of the bar has its own colour.
 * A film or episode whose files are in place stops at 90 % until its languages are settled: it waits for the
 * person's choice (grey, with "Choose languages"), then removes what was unticked; only then is it Complete.
 * A hand-picked copy with broken timing waits, grey like a pause, for "Use another copy" or "Keep it and fix it";
 * so does a book whose free downloads are used up, for the login window's answer.
 */
export function DownloadItem({ row, actions }: { row: DownloadRow; actions: RowActions }) {
  const { t, i18n } = useTranslation('downloads')
  const step = row.state === 'done' ? row.extraLanguages : null
  /** Goes on only through an answer: neither Pause nor Resume makes sense. */
  const asks = row.brokenCopy || row.loginAsked
  const word = asks ? WORD.paused : step ? STEP_WORD[step.state] : WORD[row.state]
  const waiting = isIndeterminate(row)
  const pct = percent(row.progress)
  const stateText = stageText(t, row)
  // A number only where there is one: nothing for a row that has not started, or is working without a measure.
  const showPercent = !waiting && (row.state === 'done' || row.progress > 0)
  const secondsLeft = useSecondsLeft(row.state === 'downloading' ? row.giveUpAt : null)
  const askIn = useSecondsLeft(step?.state === 'offer' ? step.askAt : null)
  const detail = [
    row.state === 'downloading' && row.speed ? formatSpeed(row.speed, i18n.language) : null,
    row.state === 'downloading' && row.eta ? formatEta(t, row.eta) : null,
    giveUpText(t, row, secondsLeft),
    ...(step ? stepDetail(t, step, i18n.language, askIn) : [])
  ].filter(Boolean)
  const { id } = row

  return (
    <li className={`qrow s-${word}`} data-state={row.state} data-stage={row.stage ?? undefined} data-step={step?.state}>
      <span className="cur" />
      <span className="thumb">
        <Poster src={row.artwork} width={row.media === 'music' ? THUMB_HEIGHT : 44} height={THUMB_HEIGHT} />
      </span>
      <div className="body">
        <div className="top">
          <PixelIcon name={MEDIA_ICON[row.media]} size={16} />
          <b title={row.title}>{row.title}</b>
          {row.target.kind === 'book' && row.target.audio && <span className="chip">{t('audiobook')}</span>}
        </div>
        <div className="hp">
          <div
            className={waiting ? 'hpbar wait' : 'hpbar'}
            role="progressbar"
            aria-label={row.title}
            aria-valuemin={0}
            aria-valuemax={100}
            // No value while nothing can be measured: assistive tech then hears "busy", not "0".
            aria-valuenow={waiting ? undefined : pct}
            aria-valuetext={waiting ? stateText : undefined}
          >
            <i style={waiting ? undefined : { width: `${pct}%` }} />
          </div>
          <span className="pct">{showPercent ? `${pct}%` : ''}</span>
        </div>
        <div className="meta">
          <span className={`state ${word}`}>{stateText}</span>
          {detail.length > 0 && <span className="mute">{detail.join(' · ')}</span>}
          {row.state === 'done' && !step && <span className="chip rec">{t('complete')}</span>}
          {row.state === 'failed' && <span>{failureText(t, row)}</span>}
        </div>
        {step?.failure && step.state === 'offer' ? (
          <div className="meta">
            <span role="alert">{t(`tracks.failure.${step.failure}`)}</span>
          </div>
        ) : null}
        {row.pictureFix === 'failed' ? (
          <div className="meta">
            <span>{t('pictureFix.failed')}</span>
          </div>
        ) : null}
      </div>
      <div className="btns">
        {row.brokenCopy ? (
          <>
            <button type="button" className="btn sm pri" onClick={() => actions.answerCopy(id, 'switch')}>
              {t('brokenCopy.switch')}
            </button>
            <button type="button" className="btn sm" onClick={() => actions.answerCopy(id, 'keep')}>
              {t('brokenCopy.keep')}
            </button>
          </>
        ) : null}
        {row.loginAsked && (
          <button type="button" className="btn sm pri" onClick={actions.answerLogin}>
            {t('loginAsked.answer')}
          </button>
        )}
        {step?.state === 'offer' && (
          <button type="button" className="btn sm pri" onClick={() => actions.chooseLanguages(id)}>
            {t('step.choose')}
          </button>
        )}
        {(row.state === 'downloading' || row.state === 'waiting') && !asks && (
          <IconButton icon="pause" label={t('button.pause')} onClick={() => actions.pause(id)} />
        )}
        {row.state === 'paused' && !asks && <IconButton icon="play" label={t('button.resume')} onClick={() => actions.resume(id)} />}
        {row.state === 'failed' && (
          <IconButton icon="retry" label={t('button.retry')} className="pri" onClick={() => actions.retry(id)} />
        )}
        {row.state === 'done' && <IconButton icon="folder" label={t('button.openFolder')} onClick={() => actions.openFolder(id)} />}
        {/* A row still settling its languages stays in the list: clearing it would drop the question. */}
        {row.state === 'done' && !step && <IconButton icon="broom" label={t('button.clear')} onClick={() => actions.clear(id)} />}
        {row.state !== 'done' && <IconButton icon="cross" label={t('button.cancel')} onClick={() => actions.cancel(id)} />}
      </div>
    </li>
  )
}

/**
 * Waiting: "The file also holds Italiano and Español." and "Asking you again in 30 minutes." after Ask me later.
 * Removing: "Italiano, Español · naming the kept tracks".
 */
function stepDetail(t: TFunction, step: NonNullable<DownloadRow['extraLanguages']>, language: string, askIn: number | null): (string | null)[] {
  if (step.state === 'offer') {
    const what = step.drops.length > 0 ? t('step.alsoHolds', { languages: languageList(step.drops, language) }) : step.renames ? t('step.unclearNames') : null
    const when = askIn === null ? null : t('step.askAgain', { count: Math.max(1, Math.ceil(askIn / 60)) })
    return [[what, when].filter(Boolean).join(' ') || null]
  }
  if (step.state === 'working') {
    const names = step.drops.length > 0 ? orderLanguages(step.drops).map(endonym).join(', ') : null
    return [names, step.renames ? t('step.namingKept') : null]
  }
  return []
}
