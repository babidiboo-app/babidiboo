import { useTranslation } from 'react-i18next'
import type { CredentialField } from '@shared/types'

interface Props {
  idPrefix: string
  fields: CredentialField[]
  values: Record<string, string>
  onChange(field: string, value: string): void
  saved: boolean
}

/** One labelled box per thing a site asks for (login, password, API key, cookie). */
export function FieldInputs({ idPrefix, fields, values, onChange, saved }: Props) {
  const { t } = useTranslation('settings')
  return (
    <>
      {fields.map((f) => (
        <div className="line" key={f.name}>
          <label className="l" htmlFor={`${idPrefix}-${f.name}`}>
            {f.optional ? t('sites.optionalField', { label: f.label }) : f.label}
          </label>
          <input
            id={`${idPrefix}-${f.name}`}
            className="field"
            type={f.kind === 'password' ? 'password' : 'text'}
            autoComplete="off"
            spellCheck={false}
            value={values[f.name] ?? ''}
            placeholder={saved ? t('sites.savedPlaceholder') : ''}
            onChange={(e) => onChange(f.name, e.target.value)}
          />
        </div>
      ))}
    </>
  )
}
