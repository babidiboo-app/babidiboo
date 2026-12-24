import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { PixelIcon } from '../PixelIcon'
import { call } from '../../lib/babi'

interface Props {
  /** The person goes on. "Never show this again" is already saved when this runs. */
  onContinue(): void
  onCancel(): void
}

/**
 * Shown before a direct torrent download when no VPN is seen. A warning, not a block: Continue goes on,
 * Cancel (or Escape) adds nothing. "Never show this again" turns the warning off in Settings.
 */
export function VpnModal({ onContinue, onCancel }: Props) {
  const { t } = useTranslation()
  const [never, setNever] = useState(false)
  const cancelButton = useRef<HTMLButtonElement>(null)
  const cancel = useRef(onCancel)
  cancel.current = onCancel

  useEffect(() => {
    const app = document.getElementById('app')
    app?.setAttribute('inert', '')
    const opener = document.activeElement as HTMLElement | null
    // Safe choice first: Enter cancels, going on takes a deliberate click.
    cancelButton.current?.focus()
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

  const goOn = async () => {
    if (never) {
      try {
        await call('settings.update', { patch: { torrent: { vpnWarning: false } } })
      } catch {
        // The download still goes on; the warning just comes back next time.
      }
    }
    onContinue()
  }

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div className="win modal narrow" role="dialog" aria-modal="true" aria-labelledby="vpn-title">
        <h2 id="vpn-title" className="title">
          {t('vpn.title')}
        </h2>
        <div className="warnbox" role="note">
          <PixelIcon name="warn" size={18} />
          <span>{t('vpn.text')}</span>
        </div>
        <label className="opt2">
          <input type="checkbox" checked={never} onChange={(e) => setNever(e.target.checked)} />
          <span className="t">
            <b>{t('vpn.never')}</b>
            <small>{t('vpn.neverSub')}</small>
          </span>
        </label>
        <div className="btns end">
          <button ref={cancelButton} type="button" className="btn" onClick={onCancel}>
            {t('actions.cancel')}
          </button>
          <button type="button" className="btn warn" onClick={() => void goOn()}>
            {t('vpn.continue')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
