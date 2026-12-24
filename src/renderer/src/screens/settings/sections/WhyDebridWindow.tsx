import { useTranslation } from 'react-i18next'
import { Modal } from '../Modal'

/** For someone who has never heard of either: why the app asks for a debrid service or a VPN at all. */
export function WhyDebridWindow({ onClose }: { onClose(): void }) {
  const { t } = useTranslation('settings')
  return (
    <Modal wide title={t('download.why.title')} onClose={onClose}>
      <div className="why">
        <p>{t('download.why.intro')}</p>
        <p>{t('download.why.risk')}</p>
        <h3>{t('download.why.debridTitle')}</h3>
        <p>{t('download.why.debrid')}</p>
        <h3>{t('download.why.vpnTitle')}</h3>
        <p>{t('download.why.vpn')}</p>
      </div>
      <div className="btns end">
        <button type="button" className="btn" data-autofocus onClick={onClose}>
          {t('download.why.ok')}
        </button>
      </div>
    </Modal>
  )
}
