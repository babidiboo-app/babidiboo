// Auto and Interactive for songs and albums: one hook per screen, one status line, and the questions
// Auto may ask: "get it again?", "only the missing N / all N again", and "take this copy?" when no
// copy states its format.
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { GrabChoice, GrabFormat, GrabOutcome, GrabPrompt, GrabTarget } from '@shared/types'
import { useNav, type Screen } from '../../app/nav'
import { call } from '../../lib/babi'
import { useDownloadActivity } from '../../lib/DownloadActivity'
import { UnsureModal } from '../../components/media/UnsureModal'
import { VpnModal } from '../../components/media/VpnModal'
import { useLeftBehind, type Rerun } from '../../components/media'
import { checkClock, useChecks } from '../../lib/useChecks'
import { Cursor, Modal, errorText } from './parts'
import { AlbumAlternatives } from './Alternatives'

interface Status {
  tone: 'ok' | 'warn'
  text: string
}

/** What the person already answered for one press of Auto; each later question's call carries it on. */
interface Answers {
  choice?: GrabChoice
  format?: GrabFormat
  vpnAccepted?: boolean
}

interface Pending {
  target: GrabTarget
  title: string
  prompt: GrabPrompt
}

export interface Grab {
  /** Auto for one song or album. */
  auto(target: GrabTarget): void
  /** Opens the Interactive list for it. */
  interactive(target: GrabTarget, title: string): void
  /** The status line and any open question; render once per screen. */
  ui: ReactNode
}

export function useGrab(from: Screen): Grab {
  const { t } = useTranslation()
  const nav = useNav()
  const [status, setStatus] = useState<Status | null>(null)
  const [pending, setPending] = useState<Pending | null>(null)
  // A direct torrent and no VPN seen: nothing is added until the person says to go on.
  const [vpn, setVpn] = useState<{ target: GrabTarget; answers: Answers } | null>(null)
  // No good copy states its format: the best one waits for the person's yes.
  const [unsure, setUnsure] = useState<{ target: GrabTarget; answers: Answers; outcome: Extract<GrabOutcome, { status: 'needsConfirm' }> } | null>(null)
  // The album Auto last found no whole copy of: its section of other albums with the same songs shows below the status.
  const [alternativesFor, setAlternativesFor] = useState<string | null>(null)
  const { begin, end } = useDownloadActivity()
  const [rerun, setRerun] = useState<Rerun | null>(null)
  const { states, forget } = useChecks()
  // False once this screen is closed: an answer landing after that is handed to the app's background scope.
  const open = useRef(true)
  const leftBehindNow = useLeftBehind()
  const leftBehind = useRef(leftBehindNow)
  leftBehind.current = leftBehindNow
  // A rerun still waiting for a check when the screen closes is handed over too.
  const pendingRerun = useRef<Rerun | null>(null)
  pendingRerun.current = rerun
  useEffect(() => {
    open.current = true
    return () => {
      open.current = false
      if (pendingRerun.current) leftBehind.current?.rerun(pendingRerun.current)
    }
  }, [])

  const report = (outcome: GrabOutcome, target: GrabTarget, answers: Answers) => {
    switch (outcome.status) {
      case 'queued':
        setStatus({ tone: 'ok', text: t('grab.queued', { title: outcome.title }) })
        break
      case 'alreadyQueued':
        setStatus({ tone: 'ok', text: t('grab.alreadyQueued', { title: outcome.title }) })
        break
      case 'noMatch':
        setStatus({
          tone: 'warn',
          text: outcome.waiting.length > 0 ? t('grab.noMatchWaiting', { count: outcome.waiting.length, sites: outcome.waiting.join(', ') }) : t('grab.noMatch')
        })
        if (target.kind === 'album') setAlternativesFor(target.albumId)
        break
      case 'notOut':
        setStatus({ tone: 'warn', text: t('grab.notOut', { title: outcome.title, date: outcome.releaseDate }) })
        break
      case 'needsChoice':
        setStatus(null)
        setPending({ target, title: outcome.title, prompt: outcome.prompt })
        break
      case 'needsVpnConfirm':
        setStatus(null)
        setVpn({ target, answers })
        break
      case 'needsConfirm':
        setStatus(null)
        setUnsure({ target, answers, outcome })
        break
    }
  }

  const run = async (target: GrabTarget, answers: Answers = {}) => {
    // The question is answered: it closes at once, whatever happens next.
    setPending(null)
    setUnsure(null)
    setVpn(null)
    // The button is already busy for this target: a second press does nothing.
    if (!begin(target)) return
    // Trying the same album again: what was offered instead may change.
    if (target.kind === 'album' && target.albumId === alternativesFor) setAlternativesFor(null)
    setRerun(null)
    // A check passed before this run started is already in its search; only one that lands meanwhile counts.
    forget()
    const since = checkClock()
    let waiting: Rerun | null = null
    let queued = false
    try {
      const outcome = await call('grab.auto', { target, ...answers })
      queued = outcome.status === 'queued'
      if (!open.current) leftBehind.current?.answered(target, outcome, answers, since)
      else {
        report(outcome, target, answers)
        if (outcome.status === 'noMatch' && outcome.waiting.length > 0) waiting = { target, title: outcome.title, options: answers.choice ? { choice: answers.choice } : {}, sites: outcome.waiting, since }
      }
    } catch (error) {
      if (!open.current) leftBehind.current?.failed(errorText(error, t))
      else setStatus({ tone: 'warn', text: errorText(error, t) })
    } finally {
      end(target, queued)
    }
    // Only now: a pass that already landed runs Auto again at once, and that needs the target free.
    if (waiting) setRerun(waiting)
  }

  // Auto left sites out while their check waited for the person: when one passes, Auto runs once more.
  useEffect(() => {
    if (!rerun) return
    if (rerun.sites.some((site) => states[site] === 'passed')) void run(rerun.target, rerun.options.choice ? { choice: rerun.options.choice } : {})
    else if (rerun.sites.every((site) => states[site] === 'failed')) {
      setRerun(null)
      setStatus({ tone: 'warn', text: t('grab.noMatch') })
    }
    // `run` only reads refs and setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rerun, states])

  const decline = () => {
    setPending(null)
    setUnsure(null)
    setVpn(null)
    setStatus({ tone: 'ok', text: t('grab.nothingAdded') })
  }

  const ui = (
    <>
      <p className={`note${status?.tone === 'ok' ? ' tip' : ''}`} role="status" hidden={!status}>
        {status?.text}
      </p>
      {alternativesFor ? (
        <AlbumAlternatives
          key={alternativesFor}
          albumId={alternativesFor}
          from={from}
          auto={(target) => void run(target)}
          interactive={(target, title) => nav.go('interactive', { target: JSON.stringify(target), title, from })}
        />
      ) : null}
      {vpn ? (
        <VpnModal
          onContinue={() => void run(vpn.target, { ...vpn.answers, vpnAccepted: true })}
          onCancel={decline}
        />
      ) : null}
      {unsure ? (
        <UnsureModal
          title={unsure.outcome.title}
          unsure={unsure.outcome.unsure}
          confirmed={unsure.outcome.confirmed}
          more={unsure.outcome.more}
          onAnswer={(format) => void run(unsure.target, { ...unsure.answers, format })}
          onCancel={decline}
        />
      ) : null}
      {pending ? <Question pending={pending} onPick={(choice) => void run(pending.target, { choice })} onClose={decline} /> : null}
    </>
  )

  return {
    auto: (target) => void run(target),
    interactive: (target, title) => nav.go('interactive', { target: JSON.stringify(target), title, from }),
    ui
  }
}

function Question({ pending, onPick, onClose }: { pending: Pending; onPick(choice: GrabChoice): void; onClose(): void }) {
  const { t } = useTranslation()
  const { prompt, title } = pending
  if (prompt.kind === 'again') {
    return (
      <Modal title={t('grab.again')} narrow onClose={onClose}>
        <p className="mute">{title}</p>
        <div className="chs">
          <Choice label={t('grab.againYes')} onClick={() => onPick('again')} first />
          <Choice label={t('grab.againNo')} onClick={onClose} />
        </div>
      </Modal>
    )
  }
  const missing = prompt.total - prompt.have
  return (
    <Modal title={t('grab.partlyTitle', { title })} narrow onClose={onClose}>
      <p className="mute">
        {t('grab.partlyText', { have: prompt.have, total: prompt.total, unit: t(`grab.units.${prompt.unit}`) })}
      </p>
      <div className="chs">
        <Choice label={t('grab.missing', { count: missing })} sub={t('grab.missingSub')} onClick={() => onPick('missing')} first />
        <Choice label={t('grab.all', { count: prompt.total })} sub={t('grab.allSub')} onClick={() => onPick('all')} />
      </div>
    </Modal>
  )
}

function Choice({ label, sub, first, onClick }: { label: string; sub?: string; first?: boolean; onClick(): void }) {
  return (
    <button className="ch" data-first={first ? '' : undefined} onClick={onClick}>
      <Cursor />
      <span className="nm">{label}</span>
      {sub ? <span className="sub mute">{sub}</span> : null}
    </button>
  )
}
