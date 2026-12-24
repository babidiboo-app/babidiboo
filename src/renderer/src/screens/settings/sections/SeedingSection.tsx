import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { SeedingMode } from '@shared/types'
import { PixelIcon } from '../../../components/PixelIcon'
import { Modal } from '../Modal'
import { Group } from './Group'
import type { SectionProps } from './types'

const MODES: readonly SeedingMode[] = ['default', 'forever', 'off']

interface Props extends SectionProps {
  /** A private site (C411…) is set up: turning sharing off can get that account banned. */
  hasPrivateSite: boolean
}

/** Torrent mode only (the screen hides it with a debrid service: there is nothing to share then). */
export function SeedingSection({ settings, onPatch, hasPrivateSite, bare }: Props) {
  const { t } = useTranslation('settings')
  const [confirmOff, setConfirmOff] = useState(false)

  const choose = (mode: SeedingMode) => {
    if (mode === 'off' && hasPrivateSite) setConfirmOff(true)
    else onPatch({ seeding: { mode } })
  }

  return (
    <Group title={t('seeding.title')} bare={bare}>
      <p className="help">{t('seeding.help')}</p>
      <div role="radiogroup" aria-label={t('seeding.title')}>
        {MODES.map((mode) => (
          <label className="opt2" key={mode} data-tip={t(`tips.seeding.${mode}`)}>
            <input type="radio" name="seeding" value={mode} checked={settings.seeding.mode === mode} onChange={() => choose(mode)} />
            <span className="t">
              <b>{t(`seeding.${mode}.title`)}</b>
              <small>{t(`seeding.${mode}.sub`)}</small>
            </span>
          </label>
        ))}
      </div>
      {confirmOff ? (
        <Modal title={t('seeding.warnTitle')} onClose={() => setConfirmOff(false)}>
          <div className="warnbox" role="alert">
            <PixelIcon name="warn" size={18} />
            <span>{t('seeding.warnText')}</span>
          </div>
          <div className="btns end">
            <button type="button" className="btn" data-autofocus onClick={() => setConfirmOff(false)}>
              {t('seeding.keep')}
            </button>
            <button
              type="button"
              className="btn warn"
              onClick={() => {
                setConfirmOff(false)
                onPatch({ seeding: { mode: 'off' } })
              }}
            >
              {t('seeding.turnOff')}
            </button>
          </div>
        </Modal>
      ) : null}
    </Group>
  )
}
