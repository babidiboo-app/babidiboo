import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import type { ConfirmCopy, GrabFormat } from '@shared/types'
import { call } from '../../lib/babi'
import { formatSize } from './format'
import { Pips } from './Pips'

interface Props {
  title: string
  /** The best copy, whose format is not stated in its name. */
  unsure: ConfirmCopy
  /** The best copy that states its format; null when there is none. */
  confirmed: ConfirmCopy | null
  /** Season or show runs: other episodes in the same case, covered by the same answer. */
  more: number
  /** The person chose. "Remember my choice" is already saved when this runs. */
  onAnswer(format: GrabFormat): void
  onCancel(): void
}

const CODEC_NAME = { hevc: 'HEVC', h264: 'H.264', av1: 'AV1' } as const

/**
 * Shown when Auto's best copy does not state its format in its name. The best copy and the best
 * one that does state it sit side by side; taking either one goes on, Cancel (or Escape) adds nothing.
 * "Remember my choice" saves which side wins in Settings, so the window does not come back.
 * Music only asks when no copy states its format, so it shows one copy, and it asks every time: nothing to remember.
 */
export function UnsureModal({ title, unsure, confirmed, more, onAnswer, onCancel }: Props) {
  const { t, i18n } = useTranslation()
  const music = unsure.guessedMusic
  const [remember, setRemember] = useState(false)
  const firstButton = useRef<HTMLButtonElement>(null)
  const cancel = useRef(onCancel)
  cancel.current = onCancel

  useEffect(() => {
    const app = document.getElementById('app')
    app?.setAttribute('inert', '')
    const opener = document.activeElement as HTMLElement | null
    // The confirmed copy comes first when there is one; Enter takes the cautious side.
    firstButton.current?.focus()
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

  const take = async (format: GrabFormat) => {
    if (remember) {
      try {
        await call('settings.update', { patch: { quality: { unsure: format } } })
      } catch {
        // The copy is still taken; the question just comes back next time.
      }
    }
    onAnswer(format)
  }

  const formatLine = (copy: ConfirmCopy, sure: boolean): string => {
    if (copy.guessedMusic) return t('grab.musicUnsure.format', { format: t(`grab.musicUnsure.formats.${copy.guessedMusic}`) })
    if (sure) return copy.codec ? t('grab.unsure.formatConfirmed', { codec: CODEC_NAME[copy.codec] }) : t('grab.unsure.formatConfirmedPlain')
    return copy.guessedCodec ? t('grab.unsure.formatGuessed', { codec: CODEC_NAME[copy.guessedCodec.codec] }) : t('grab.unsure.formatUnknown')
  }

  const card = (heading: string, copy: ConfirmCopy, sure: boolean, format: GrabFormat, label: string, first: boolean) => (
    <section className="ucard" aria-label={heading}>
      <h3 className="uh">{heading}</h3>
      <dl className="ufacts">
        <dt>{t('interactive:site')}</dt>
        <dd>{copy.site}</dd>
        {copy.guessedMusic ? null : (
          <>
            <dt>{t('grab.unsure.quality')}</dt>
            <dd>{copy.qualityLabel}</dd>
          </>
        )}
        <dt>{t('grab.unsure.size')}</dt>
        <dd>{copy.sizeBytes === null ? t('grab.unsure.sizeUnknown') : formatSize(copy.sizeBytes, i18n.language)}</dd>
        <dt>{t('grab.unsure.sharers')}</dt>
        <dd>
          {copy.trust ? (
            <>
              <Pips filled={copy.trustPips} max={3} risky={copy.trust === 'risky'} /> {t(`interactive:trust.${copy.trust}`)}
            </>
          ) : (
            '–'
          )}
        </dd>
      </dl>
      <p className="ufmt">{formatLine(copy, sure)}</p>
      <button ref={first ? firstButton : undefined} type="button" className="btn" onClick={() => void take(format)}>
        {label}
      </button>
    </section>
  )

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="win modal" role="dialog" aria-modal="true" aria-labelledby="unsure-title">
        <h2 id="unsure-title" className="title">
          {t(music ? 'grab.musicUnsure.title' : 'grab.unsure.title', { title })}
        </h2>
        <p className="mute">{t(music ? 'grab.musicUnsure.text' : confirmed ? 'grab.unsure.text' : 'grab.unsure.textAlone')}</p>
        <div className={confirmed ? 'ucards' : 'ucards one'}>
          {confirmed ? card(t('grab.unsure.safeHeading'), confirmed, true, 'confirmed', t('grab.unsure.takeConfirmed'), true) : null}
          {card(t('grab.unsure.bestHeading'), unsure, false, 'best', t(music ? 'grab.musicUnsure.take' : 'grab.unsure.takeBest'), !confirmed)}
        </div>
        {more > 0 ? <p className="mute">{t('grab.unsure.more', { count: more })}</p> : null}
        {music ? null : (
          <label className="opt2">
            <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
            <span className="t">
              <b>{t('grab.unsure.remember')}</b>
              <small>{t('grab.unsure.rememberSub')}</small>
            </span>
          </label>
        )}
        <div className="btns end">
          <button type="button" className="btn" onClick={onCancel}>
            {t('actions.cancel')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
