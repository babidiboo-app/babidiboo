// Opens on any screen when Z-Library's free downloads are used up for today and a book waits for a login (SPEC ›
// Books, "The daily limit"). One window and one answer for every waiting row. Escape and a click outside count as
// "Not now". It waits for any other window to close first, and once answered it stays away while main applies it.
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { ZlibraryLimitAnswer } from '@shared/types'
import { call } from '../lib/babi'
import { useDownloadRows } from '../lib/DownloadActivity'
import { Modal } from '../screens/settings/Modal'
import { ErrorScope, useReport } from '../screens/settings/report'
import { HowToWindow } from '../screens/settings/sections/HowToWindow'
import { ZlibraryLoginForm, type ZlibraryFields } from '../screens/settings/sections/ZlibraryLoginForm'
import '../screens/settings/settings.css'

const NOTHING_TYPED: ZlibraryFields = { email: '', password: '' }
const NONE: ReadonlySet<number> = new Set()

/** The windows on screen, told to ask again (see `askLoginAgain`). */
const askers = new Set<() => void>()

/** "Answer" on a waiting row: the window comes back even when an earlier answer never took effect. */
export function askLoginAgain(): void {
  for (const ask of askers) ask()
}

interface Props {
  /** Told when the window opens and closes, so the other windows wait their turn. */
  onOpen(open: boolean): void
}

export function LoginWindow(props: Props) {
  return <ErrorScope>{(error, clearError) => <Window {...props} error={error} clearError={clearError} />}</ErrorScope>
}

function Window({ onOpen, error, clearError }: Props & { error: string | null; clearError(): void }) {
  const { t } = useTranslation('settings')
  const report = useReport()
  const { rows } = useDownloadRows()
  /** Rows already answered for, until main has moved them on. */
  const [answered, setAnswered] = useState(NONE)
  const [open, setOpen] = useState(false)
  const [howTo, setHowTo] = useState(false)
  const [values, setValues] = useState(NOTHING_TYPED)
  const waiting = (rows ?? []).filter((r) => r.loginAsked).map((r) => r.id)
  const wanted = waiting.some((id) => !answered.has(id))
  const shown = open && wanted

  useEffect(() => {
    const ask = () => setAnswered(NONE)
    askers.add(ask)
    return () => void askers.delete(ask)
  }, [])

  useEffect(() => {
    const asked = new Set((rows ?? []).filter((r) => r.loginAsked).map((r) => r.id))
    setAnswered((now) => ([...now].every((id) => asked.has(id)) ? now : new Set([...now].filter((id) => asked.has(id)))))
  }, [rows])

  useEffect(() => {
    if (!wanted) {
      setOpen(false)
      setHowTo(false)
      return
    }
    const openWhenAlone = () => {
      if (document.querySelector('[role="dialog"]')) return
      others.disconnect()
      setOpen(true)
    }
    // Every window is a direct child of the page's body.
    const others = new MutationObserver(openWhenAlone)
    others.observe(document.body, { childList: true })
    openWhenAlone()
    return () => others.disconnect()
  }, [wanted])

  useEffect(() => {
    onOpen(shown)
    return () => onOpen(false)
  }, [shown, onOpen])

  if (!shown) return null

  const answer = (choice: ZlibraryLimitAnswer) => {
    setAnswered(new Set(waiting))
    setValues(NOTHING_TYPED)
    clearError()
    call('downloads.answerLogin', { answer: choice }).catch((e: unknown) => {
      report(e)
      setAnswered(NONE)
    })
  }

  // In place of the login, not over it: Escape would otherwise close both windows, and answer "Not now".
  if (howTo) return <HowToWindow id="zlibrary" onClose={() => setHowTo(false)} />

  return (
    <Modal wide title={t('zlibrary.limit.title')} text={t('zlibrary.limit.text')} onClose={() => answer('notNow')}>
      {error ? (
        <div className="note" role="alert">
          {error}
        </div>
      ) : null}
      <p className="mute">{t('zlibrary.limit.notNowText')}</p>
      <ZlibraryLoginForm
        values={values}
        onChange={setValues}
        onLoggedIn={() => answer('loggedIn')}
        howTo={(busy) => (
          <button type="button" className="link" disabled={busy} onClick={() => setHowTo(true)}>
            {t('howto.button')}
          </button>
        )}
      >
        <button type="button" className="btn" data-tip={t('zlibrary.limit.neverTip')} onClick={() => answer('never')}>
          {t('zlibrary.limit.never')}
        </button>
        <button type="button" className="btn" onClick={() => answer('notNow')}>
          {t('zlibrary.limit.notNow')}
        </button>
      </ZlibraryLoginForm>
    </Modal>
  )
}
