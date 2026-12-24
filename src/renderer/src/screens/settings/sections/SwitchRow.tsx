import { useId } from 'react'

interface Props {
  label: string
  checked: boolean
  onChange(value: boolean): void
  tip: string
}

/** A label with an on/off switch on the right (Start at login, Show the message bar). */
export function SwitchRow({ label, checked, onChange, tip }: Props) {
  const id = useId()
  return (
    <div className="swrow" data-tip={tip}>
      <label htmlFor={id}>{label}</label>
      <input id={id} className="sw" type="checkbox" role="switch" checked={checked} onChange={(e) => onChange(e.target.checked)} />
    </div>
  )
}
