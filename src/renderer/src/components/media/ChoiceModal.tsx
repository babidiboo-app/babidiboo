import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

export interface Choice {
  label: string
  sub?: string
  onPick(): void
}

interface Props {
  title: string
  text: string
  choices: Choice[]
  onCancel(): void
  /** The word on the button that closes it without a choice; "Cancel" by default. */
  cancelLabel?: string
}

/** Small window with big one-click choices. Cancel, Escape or a click outside closes it. */
export function ChoiceModal({ title, text, choices, onCancel, cancelLabel }: Props) {
  const { t } = useTranslation()
  const first = useRef<HTMLButtonElement>(null)
  const cancel = useRef(onCancel)
  cancel.current = onCancel

  useEffect(() => {
    const app = document.getElementById('app')
    app?.setAttribute('inert', '')
    const opener = document.activeElement as HTMLElement | null
    first.current?.focus()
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

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="win modal narrow" role="dialog" aria-modal="true" aria-labelledby="choice-title">
        <h2 id="choice-title" className="title">
          {title}
        </h2>
        <p className="mute">{text}</p>
        <div className="chs">
          {choices.map((choice, i) => (
            <button key={i} ref={i === 0 ? first : undefined} className="ch" onClick={choice.onPick}>
              <span className="cur" />
              <span className="nm">{choice.label}</span>
              {choice.sub ? <span className="sub mute">{choice.sub}</span> : null}
            </button>
          ))}
        </div>
        <div className="btns end">
          <button className="btn" onClick={onCancel}>
            {cancelLabel ?? t('actions.cancel')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
