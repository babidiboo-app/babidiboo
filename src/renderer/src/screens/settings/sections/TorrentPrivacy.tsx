import { useTranslation } from 'react-i18next'
import { SwitchRow } from './SwitchRow'
import type { SectionProps } from './types'

/** Direct torrent only: the "no VPN" warning, switched back on here after "Never show this again" (SPEC: torrent mode). */
export function TorrentPrivacy({ settings, onPatch }: SectionProps) {
  const { t } = useTranslation('settings')
  return (
    <SwitchRow
      label={t('download.torrent.vpnWarning')}
      checked={settings.torrent.vpnWarning}
      onChange={(vpnWarning) => onPatch({ torrent: { vpnWarning } })}
      tip={t('tips.vpnWarning')}
    />
  )
}
