// The small "what does this do" note: rest the mouse on anything inside the scope that carries a
// data-tip for 0.6 s. It goes away on move, click, key or scroll. Port of the demo's #tip.
import { useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

export const HOVER_NOTE_MS = 600

interface Note {
  text: string
  target: HTMLElement
}

export function HoverNotes({ children }: { children: ReactNode }) {
  const [note, setNote] = useState<Note | null>(null)
  const [at, setAt] = useState<{ x: number; y: number } | null>(null)
  const timer = useRef<number | undefined>(undefined)
  const tip = useRef<HTMLDivElement | null>(null)

  const hide = () => {
    clearTimeout(timer.current)
    setNote(null)
    setAt(null)
  }

  useEffect(() => {
    const events = ['mousedown', 'keydown', 'wheel', 'scroll'] as const
    for (const e of events) document.addEventListener(e, hide, true)
    return () => {
      for (const e of events) document.removeEventListener(e, hide, true)
      clearTimeout(timer.current)
    }
  }, [])

  // Measure once the text is in, so the note stays inside the window.
  useLayoutEffect(() => {
    if (!note || !tip.current) return
    const box = note.target.getBoundingClientRect()
    const { offsetWidth: width, offsetHeight: height } = tip.current
    const x = Math.max(6, Math.min(window.innerWidth - width - 6, box.left + box.width / 2 - width / 2))
    const below = box.bottom + 8
    setAt({ x, y: below + height > window.innerHeight - 6 ? box.top - height - 8 : below })
  }, [note])

  const tipTarget = (e: MouseEvent) => (e.target as HTMLElement).closest<HTMLElement>('[data-tip]')

  const onOver = (e: MouseEvent) => {
    const target = tipTarget(e)
    if (!target || (target as HTMLButtonElement).disabled) return
    if (e.relatedTarget instanceof Node && target.contains(e.relatedTarget)) return
    hide()
    const text = target.dataset.tip
    if (!text) return
    timer.current = window.setTimeout(() => {
      if (target.isConnected) setNote({ text, target })
    }, HOVER_NOTE_MS)
  }

  const onOut = (e: MouseEvent) => {
    const target = tipTarget(e)
    if (target && !(e.relatedTarget instanceof Node && target.contains(e.relatedTarget))) hide()
  }

  return (
    <div style={{ display: 'contents' }} onMouseOver={onOver} onMouseOut={onOut}>
      {children}
      {createPortal(
        <div id="tip" role="tooltip" ref={tip} hidden={!note} style={at ? { left: at.x, top: at.y } : { left: 0, top: 0 }}>
          {note?.text}
        </div>,
        document.body
      )}
    </div>
  )
}
