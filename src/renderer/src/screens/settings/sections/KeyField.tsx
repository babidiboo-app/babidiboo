import type { FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { HowToButton, type HowToId } from './HowToWindow'

export const MAX_KEY_LENGTH = 512

interface Props {
  id: string
  label: string
  /** The how-to window for this key. */
  howTo: HowToId
  value: string
  onChange(value: string): void
  /** A key is already stored: it is never shown again, only "Key saved". */
  isSet?: boolean
  /** Settings saves on its own button; the wizard keeps the value until Done. */
  onSave?(): void
  onClear?(): void
  busy?: boolean
}

/** A key box for an outside service (TMDB, Fanart.tv): optional, with its how-to window. */
export function KeyField({ id, label, howTo, value, onChange, isSet, onSave, onClear, busy }: Props) {
  const { t } = useTranslation('settings')
  const tooLong = value.trim().length > MAX_KEY_LENGTH
  const submit = (e: FormEvent) => {
    e.preventDefault()
    if (!tooLong && value.trim() !== '') onSave?.()
  }
  return (
    <form onSubmit={submit}>
      <div className="line">
        <label className="l" htmlFor={id}>
          {label}
        </label>
        <span className="chip">{t('optional')}</span>
        <input
          id={id}
          className="field"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={isSet ? t('extras.keySaved') : t('extras.placeholder')}
          onChange={(e) => onChange(e.target.value)}
        />
        {onSave ? (
          <button type="submit" className="btn sm" disabled={busy || tooLong || value.trim() === ''} aria-label={t('extras.saveLabel', { name: label })}>
            {t('extras.save')}
          </button>
        ) : null}
        {isSet && onClear ? (
          <button type="button" className="btn sm" disabled={busy} aria-label={t('extras.removeLabel', { name: label })} onClick={onClear}>
            {t('extras.remove')}
          </button>
        ) : null}
      </div>
      {tooLong ? (
        <div className="okline bad" role="alert">
          {t('extras.tooLong', { name: label })}
        </div>
      ) : null}
      <div className="btns">
        <HowToButton id={howTo} />
      </div>
    </form>
  )
}
