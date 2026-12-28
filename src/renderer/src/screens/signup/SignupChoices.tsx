// The ways into the sign-up window: one row with its button for each.
import { useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import type { SignupSite } from '@shared/types'
import { SIGNUP_FLOWS, SignupWindow, type SignupFlow } from './SignupWindow'
import './signup.css'

interface Props {
  site: SignupSite
  /** Another account than the one connected now. */
  fresh?: boolean
  /** See SignupWindow. */
  keyForm?: ReactNode
}

interface RowProps extends Props {
  flow: SignupFlow
  title: string
  about: string
  primary?: boolean
}

export function SignupRow({ site, flow, title, about, primary = false, fresh = false, keyForm }: RowProps) {
  const { t } = useTranslation('signup')
  const [open, setOpen] = useState(false)
  return (
    <div className="su-choice" role="group" aria-label={title}>
      <span>
        <b>{title}</b>
        <small>{about}</small>
      </span>
      <button type="button" className={primary ? 'btn pri' : 'btn'} onClick={() => setOpen(true)}>
        {t(`choice.${flow}.go`)}
      </button>
      {open ? <SignupWindow site={site} flow={flow} fresh={fresh} keyForm={keyForm} onClose={() => setOpen(false)} /> : null}
    </div>
  )
}

/** "I'm new here" and "I already have an account", for one site. */
export function SignupChoices({ site, ...rest }: Props) {
  const { t } = useTranslation('signup')
  const flows = (['create', 'signin'] as const).filter((flow) => SIGNUP_FLOWS[site][flow])
  const vars = { site: t(`sites.${site}`) }
  return (
    <div className="su-choices">
      {flows.map((flow, i) => (
        <SignupRow
          key={flow}
          site={site}
          flow={flow}
          title={t(`choice.${flow}.title`, vars)}
          about={t(site === 'c411' ? `choice.${flow}.c411` : `choice.${flow}.about`, vars)}
          primary={i === 0}
          {...rest}
        />
      ))}
    </div>
  )
}
