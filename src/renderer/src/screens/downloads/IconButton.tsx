import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { PixelIcon, type PixelIconName } from '../../components/PixelIcon'

/** How long the pointer rests on an icon button before its name appears. */
export const HOVER_NOTE_MS = 600

interface Props {
  icon: PixelIconName
  /** The button's name: the accessible label and the hover note. */
  label: string
  onClick(): void
  className?: string
}

/** Small icon button; shows its name in a note after the pointer has rested on it for 0.6 s. */
export function IconButton({ icon, label, onClick, className }: Props) {
  const button = useRef<HTMLButtonElement>(null)
  const note = useRef<HTMLDivElement>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [open, setOpen] = useState(false)
  const [pos, setPos] = useState({ x: 0, y: 0 })

  const hide = () => {
    clearTimeout(timer.current)
    timer.current = undefined
    setOpen(false)
  }
  useEffect(() => () => clearTimeout(timer.current), [])

  const arm = (e: MouseEvent) => {
    if (e.relatedTarget instanceof Node && button.current?.contains(e.relatedTarget)) return
    clearTimeout(timer.current)
    timer.current = setTimeout(() => setOpen(true), HOVER_NOTE_MS)
  }

  // Centre the note under the button, flipping above it when it would leave the window.
  useLayoutEffect(() => {
    if (!open || !button.current || !note.current) return
    const r = button.current.getBoundingClientRect()
    const { offsetWidth: w, offsetHeight: h } = note.current
    const x = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2))
    let y = r.bottom + 8
    if (y + h > window.innerHeight - 6) y = r.top - h - 8
    setPos({ x, y })
  }, [open])

  return (
    <>
      <button
        ref={button}
        type="button"
        className={`btn ib sm ${className ?? ''}`.trim()}
        aria-label={label}
        onMouseEnter={arm}
        onMouseLeave={hide}
        onClick={() => {
          hide()
          onClick()
        }}
      >
        <PixelIcon name={icon} size={18} />
      </button>
      {open &&
        createPortal(
          <div id="tip" role="tooltip" ref={note} style={{ left: pos.x, top: pos.y }}>
            {label}
          </div>,
          document.body
        )}
    </>
  )
}
