import { useEffect } from 'react'
import { nearest, type Arrow } from './spatial'

const ARROWS: Record<string, true> = { ArrowUp: true, ArrowDown: true, ArrowLeft: true, ArrowRight: true }
const FOCUSABLE = 'button:not([disabled]),a[href],input:not([type=hidden]),select'

/** Installs the arrow-key focus movement for the whole window. */
export function useSpatialKeys(): void {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!ARROWS[e.key] || e.defaultPrevented) return
      const active = document.activeElement as HTMLElement | null
      if (active?.tagName === 'SELECT') return
      const typing = active instanceof HTMLInputElement && active.type !== 'checkbox' && active.type !== 'radio'
      if (typing && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) return
      const all = [...document.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
        (el) => el.getClientRects().length > 0 && !el.closest('[inert]')
      )
      e.preventDefault()
      if (!active || active === document.body || active.id === 'scroll') {
        ;(document.querySelector<HTMLElement>('.mi.on') ?? all[0])?.focus()
        return
      }
      const others = all.filter((el) => el !== active)
      const i = nearest(active.getBoundingClientRect(), others.map((el) => el.getBoundingClientRect()), e.key as Arrow)
      if (i >= 0) others[i]!.focus()
    }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [])
}
