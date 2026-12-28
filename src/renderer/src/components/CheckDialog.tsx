// The "I am human" check of a site, in a box over whatever is on screen. Main says when one is
// needed and lays the site's page over the empty part of the box (services/cloudflare); this only
// draws what is around it. A native modal dialog, so everything else, other windows of the app
// included, is out of reach until it closes, and is left as it was.
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { call, on } from '../lib/babi'
import './check.css'

export function CheckDialog() {
  const [site, setSite] = useState<string | null>(null)
  useEffect(() => on('cloudflare.check', (check) => setSite((now) => (check.state === 'shown' ? check.site : now === check.site ? null : now))), [])
  if (site === null) return null
  return (
    <CheckBox
      key={site}
      site={site}
      onClose={() => {
        setSite(null)
        void call('check.close').catch(() => undefined)
      }}
    />
  )
}

function CheckBox({ site, onClose }: { site: string; onClose(): void }) {
  const { t } = useTranslation('common')
  const titleId = useId()
  const helpId = useId()
  const box = useRef<HTMLDialogElement | null>(null)
  const page = useRef<HTMLDivElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  // Layout effect: its clean-up still finds the dialog in the page, so closing it gives the focus back.
  useLayoutEffect(() => {
    const dialog = box.current!
    dialog.showModal()
    // Not on Close: a Space or Enter typed as the box appears must not dismiss it.
    dialog.focus()
    const place = () => {
      const { x, y, width, height } = page.current!.getBoundingClientRect()
      void call('check.place', { area: { x, y, width, height } }).catch(() => undefined)
    }
    // On the window, before the listeners of a window underneath, which would close too.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      close.current()
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('keydown', onKey, true)
      dialog.close()
    }
  }, [])

  return createPortal(
    <dialog
      ref={box}
      className="win check-win"
      tabIndex={-1}
      aria-labelledby={titleId}
      aria-describedby={helpId}
      onCancel={(e) => {
        e.preventDefault()
        onClose()
      }}
    >
      <div className="check-bar">
        <h2 id={titleId} className="title">
          {t('check.title', { site })}
        </h2>
        <button type="button" className="btn sm" onClick={onClose}>
          {t('check.close')}
        </button>
      </div>
      <p id={helpId} className="mute check-help">
        {t('check.help', { site })}
      </p>
      <div ref={page} className="check-page">
        <p className="mute">{t('check.loading')}</p>
      </div>
    </dialog>,
    document.body
  )
}
