// A site's real page inside babidiboo, with the steps beside it. Main lays the page over the empty
// box on the right (services/signup); this window only draws what is around it. Only Close closes
// it: Escape or a stray click must not throw away a half-filled form.
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { SIGNUP_PAGES, type PageArea, type SignupSite, type SignupStep, type SignupView } from '@shared/types'
import { call, on } from '../../lib/babi'
import { useErrorText } from '../settings/report'
import './signup.css'

export type SignupFlow = 'create' | 'signin'

/** The steps each button leads through. Real-Debrid signs in and allows babidiboo on one page. */
export const SIGNUP_FLOWS: Record<SignupSite, Partial<Record<SignupFlow, readonly SignupStep[]>>> = {
  alldebrid: { create: ['account', 'email', 'plan', 'allow'], signin: ['signin', 'allow'] },
  realdebrid: { signin: ['allow'] },
  c411: { create: ['account', 'signin', 'connect'], signin: ['signin', 'connect'] }
}

interface Props {
  site: SignupSite
  flow: SignupFlow
  /** Another account: nobody is signed in on the site any more. */
  fresh: boolean
  /** Closed by the user, or the account is connected. */
  onClose(): void
  /** The box for the `connect` step, for a key babidiboo did not pick up by itself. */
  keyForm?: ReactNode
}

export function SignupWindow({ site, flow, fresh, onClose, keyForm }: Props) {
  const { t, i18n } = useTranslation('signup')
  const errorText = useErrorText()
  const titleId = useId()
  const closeButton = useRef<HTMLButtonElement | null>(null)
  const place = useRef<HTMLDivElement | null>(null)
  const close = useRef(onClose)
  close.current = onClose
  const [view, setView] = useState<SignupView | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** The account turned out to have no plan: one more step before allowing. */
  const [planToo, setPlanToo] = useState(false)

  const flowSteps = SIGNUP_FLOWS[site][flow] ?? []
  const steps = planToo && !flowSteps.includes('plan') ? flowSteps.flatMap((s): SignupStep[] => (s === 'allow' ? ['plan', s] : [s])) : flowSteps
  const step = view?.step ?? steps[0]!
  const at = steps.indexOf(step)
  const link = view?.link ?? null
  const vars = { site: t(`sites.${site}`) }

  const run = (work: Promise<void>) => {
    setError(null)
    work.catch((e: unknown) => setError(errorText(e)))
  }
  const show = (to: SignupStep) => run(call('signup.show', { step: to }))

  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const root = document.getElementById('root')
    root?.setAttribute('inert', '')
    closeButton.current?.focus()
    const area = (): PageArea => {
      const { x, y, width, height } = place.current!.getBoundingClientRect()
      return { x, y, width, height }
    }
    const off = on('signup.changed', setView)
    const onResize = () => void call('signup.place', { area: area() }).catch(() => undefined)
    window.addEventListener('resize', onResize)
    run(call('signup.open', { site, step: steps[0]!, area: area(), fresh }))
    return () => {
      off()
      window.removeEventListener('resize', onResize)
      void call('signup.close').catch(() => undefined)
      root?.removeAttribute('inert')
      if (opener?.isConnected) opener.focus()
    }
    // One window, one visit: a changed prop never restarts it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // The address for allowing babidiboo only exists once the service has answered.
  const hasPage = view !== null && (step !== 'allow' || link?.state === 'waiting')

  useEffect(() => {
    if (link?.state === 'connected') close.current()
  }, [link])

  const again = (label: string) => (
    <button type="button" className="btn sm" onClick={() => show('allow')}>
      {label}
    </button>
  )

  const linkState = () => {
    switch (link?.state) {
      case undefined:
      case 'asking':
        return <p>{t('link.asking', vars)}</p>
      case 'waiting':
        return (
          <>
            <p>{link.code === null ? t(`link.${site}.allow`, vars) : t(`link.${site}.code`, { ...vars, code: link.code })}</p>
            {link.code === null ? null : <p className="su-code">{link.code}</p>}
            <p role="status">{t(link.offline ? 'link.offline' : 'link.waiting', vars)}</p>
          </>
        )
      case 'checking':
        return <p role="status">{t(link.offline ? 'link.offline' : 'link.checking', vars)}</p>
      case 'connected':
        return <p role="status">{t('link.connected')}</p>
      case 'expired':
        return (
          <>
            <p role="alert">{t('link.expired')}</p>
            {again(t('link.newCode'))}
          </>
        )
      case 'failed':
        return (
          <>
            <p role="alert">{t(`link.failed.${link.reason}`, vars)}</p>
            {link.reason === 'noPlan' ? (
              <button
                type="button"
                className="btn sm"
                onClick={() => {
                  setPlanToo(true)
                  show('plan')
                }}
              >
                {t('steps.plan')}
              </button>
            ) : (
              again(t('tryAgain'))
            )}
          </>
        )
    }
  }

  /** The step where the user creates a key on the page. */
  const keyState = () => {
    switch (link?.state) {
      case 'checking':
        return <p role="status">{t(link.offline ? 'link.key.offline' : 'link.key.checking', vars)}</p>
      case 'connected':
        return <p role="status">{t('link.connected')}</p>
      case 'failed':
        return (
          <>
            <p role="alert">{t(link.reason === 'refused' ? 'link.key.refused' : 'link.key.unchecked', vars)}</p>
            {keyForm}
          </>
        )
      default:
        return (
          <>
            <p>{t('help.connect', vars)}</p>
            {keyForm}
          </>
        )
    }
  }

  const helpKey = i18n.exists(`help.${site}.${step}`, { ns: 'signup' }) ? `help.${site}.${step}` : `help.${step}`
  const address = view?.page.url ? new URL(view.page.url) : null

  return createPortal(
    <div className="su-scrim">
      <div className="win su-win" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="su-bar">
          <h2 id={titleId} className="title">
            {t(`title.${flow}`, vars)}
          </h2>
          <button ref={closeButton} type="button" className="btn sm" onClick={onClose}>
            {t('close')}
          </button>
        </div>
        <div className="su-side">
          <ol>
            {steps.map((id, i) => (
              <li key={id} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}>
                {i < at ? (
                  <button type="button" onClick={() => show(id)}>
                    ✓ {t(`done.${id}`)}
                  </button>
                ) : (
                  <b>
                    {i + 1}. {t(`steps.${id}`)}
                  </b>
                )}
                {i === at ? (
                  <div className="su-now">
                    {id === 'allow' ? linkState() : id === 'connect' ? keyState() : <p>{t(helpKey, vars)}</p>}
                    <div className="btns">
                      {i < steps.length - 1 ? (
                        <button type="button" className="btn pri sm" onClick={() => show(steps[i + 1]!)}>
                          {t('next')}
                        </button>
                      ) : null}
                      {hasPage && SIGNUP_PAGES[site][id] !== null ? (
                        <button type="button" className="link" onClick={() => show(id)}>
                          {t('showAgain')}
                        </button>
                      ) : null}
                    </div>
                  </div>
                ) : null}
              </li>
            ))}
          </ol>
          {view?.page.blocked ? (
            <p className="su-note" role="status">
              {t('blocked', { host: view.page.blocked })}
            </p>
          ) : null}
          {error ? (
            <p className="su-note bad" role="alert">
              {error}
            </p>
          ) : null}
          <div className="su-foot">
            <p>{t(step === 'plan' ? 'foot.pay' : 'foot.page', vars)}</p>
            <button type="button" className="link" disabled={!hasPage} onClick={() => run(call('signup.openInBrowser'))}>
              {t('inBrowser')}
            </button>
          </div>
        </div>
        <div className="su-main">
          <div className="su-addr">
            {address ? (
              <>
                🔒 <b>{address.host}</b>
                {address.pathname}
              </>
            ) : null}
          </div>
          <div ref={place} className="su-page">
            {view?.page.status === 'failed' ? (
              <div role="alert">
                <p>{t('pageFailed', vars)}</p>
                <button type="button" className="btn sm" onClick={() => show(step)}>
                  {t('tryAgain')}
                </button>
              </div>
            ) : view?.page.status === 'ready' ? null : (
              <p className="mute">{t('loading')}</p>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
