// A window over the page: plain dark scrim, no animation. Escape or a click outside closes it.
// The page behind is made inert so arrow keys and Tab cannot wander into it.
import { useEffect, useId, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

interface Props {
  title: string
  /** Small accent line above the title, e.g. "New in this version". */
  kicker?: string
  text?: string
  onClose(): void
  children: ReactNode
  wide?: boolean
}

export function Modal({ title, kicker, text, onClose, children, wide }: Props) {
  const id = useId()
  const box = useRef<HTMLDivElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const root = document.getElementById('root')
    root?.setAttribute('inert', '')
    // querySelector takes the first match of ANY selector in the list, so the marked element is asked for on its own first.
    const first = box.current?.querySelector<HTMLElement>('[data-autofocus]') ?? box.current?.querySelector<HTMLElement>('button,input')
    first?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopPropagation()
      close.current()
    }
    document.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('keydown', onKey, true)
      root?.removeAttribute('inert')
      if (opener?.isConnected) opener.focus()
    }
  }, [])

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={wide ? 'win modal' : 'win modal narrow'} role="dialog" aria-modal="true" aria-labelledby={id}>
        {kicker ? <p className="kicker">{kicker}</p> : null}
        <h2 id={id} className="title">
          {title}
        </h2>
        {text ? <p className="mute">{text}</p> : null}
        {children}
      </div>
    </div>,
    document.body
  )
}
