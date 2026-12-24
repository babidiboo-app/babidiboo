import { useTranslation } from 'react-i18next'
import { call } from '../../../lib/babi'
import { PixelIcon } from '../../../components/PixelIcon'
import { useReport } from '../report'
import { Group } from './Group'
import type { SectionProps } from './types'

const KINDS = ['movies', 'tv', 'music', 'books'] as const

export function FoldersSection({ settings, onPatch, bare }: SectionProps) {
  const { t } = useTranslation('settings')
  const report = useReport()

  const pick = async (kind: (typeof KINDS)[number]) => {
    try {
      const path = await call('settings.pickFolder', { kind })
      if (path) onPatch({ folders: { [kind]: path } })
    } catch (error) {
      report(error)
    }
  }

  return (
    <Group title={t('folders.title')} bare={bare}>
      {KINDS.map((kind) => (
        <div className="line" key={kind}>
          <label className="l" htmlFor={`folder-${kind}`}>
            {t(`folders.${kind}`)}
          </label>
          <input id={`folder-${kind}`} className="field" value={settings.folders[kind]} readOnly />
          <button
            type="button"
            className="btn sm"
            aria-label={t('folders.changeLabel', { kind: t(`folders.${kind}`) })}
            data-tip={t(`tips.folder.${kind}`)}
            onClick={() => void pick(kind)}
          >
            <PixelIcon name="folder" size={16} />
            {t('folders.change')}
          </button>
        </div>
      ))}
    </Group>
  )
}
