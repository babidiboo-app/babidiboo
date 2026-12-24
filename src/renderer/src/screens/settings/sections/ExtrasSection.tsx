import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SecretName } from '@shared/types'
import { call } from '../../../lib/babi'
import { useReport } from '../report'
import { Group } from './Group'
import { KeyField } from './KeyField'

export const EXTRA_KEYS = ['tmdbKey', 'fanartKey'] as const
export type ExtraKey = (typeof EXTRA_KEYS)[number]

/** Wizard page: both boxes, kept in the wizard until Done. Both optional. */
export function ExtrasFields({ values, onChange }: { values: Record<ExtraKey, string>; onChange(name: ExtraKey, value: string): void }) {
  const { t } = useTranslation('settings')
  return (
    <>
      <p className="help">{t('extras.help')}</p>
      {EXTRA_KEYS.map((name) => (
        <div key={name} className="extra">
          <KeyField
            id={`extra-${name}`}
            label={t(`extras.${name}.label`)}
            howTo={name}
            value={values[name]}
            onChange={(v) => onChange(name, v)}
          />
        </div>
      ))}
    </>
  )
}

/** Settings block: each key saves on its own button and is never shown again. */
export function ExtrasSection() {
  const { t } = useTranslation('settings')
  const report = useReport()
  const [isSet, setIsSet] = useState<Record<SecretName, boolean> | null>(null)
  const [values, setValues] = useState<Record<ExtraKey, string>>({ tmdbKey: '', fanartKey: '' })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let live = true
    call('settings.secretsSet').then((s) => live && setIsSet(s), report)
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const write = async (name: ExtraKey, value: string | null) => {
    setBusy(true)
    try {
      await call('settings.setSecret', { name, value })
      setIsSet((s) => (s ? { ...s, [name]: value !== null } : s))
      setValues((v) => ({ ...v, [name]: '' }))
    } catch (error) {
      report(error)
    } finally {
      setBusy(false)
    }
  }

  return (
    <Group title={t('extras.title')}>
      <p className="help">{t('extras.help')}</p>
      {EXTRA_KEYS.map((name) => (
        <div key={name} className="extra">
          <KeyField
            id={`extra-${name}`}
            label={t(`extras.${name}.label`)}
            howTo={name}
            value={values[name]}
            onChange={(v) => setValues((all) => ({ ...all, [name]: v }))}
            isSet={isSet?.[name]}
            busy={busy}
            onSave={() => void write(name, values[name].trim())}
            onClear={() => void write(name, null)}
          />
        </div>
      ))}
    </Group>
  )
}
