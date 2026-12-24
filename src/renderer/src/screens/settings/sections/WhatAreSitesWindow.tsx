import { useTranslation } from 'react-i18next'
import { Modal } from '../Modal'

/** For someone who has never used torrents: what these sites are and why the page offers more of them. */
export function WhatAreSitesWindow({ onClose }: { onClose(): void }) {
  const { t } = useTranslation('settings')
  return (
    <Modal wide title={t('sites.what.title')} onClose={onClose}>
      <div className="why">
        <p>{t('sites.what.intro')}</p>
        <p>{t('sites.what.sites')}</p>
        <h3>{t('sites.what.languageTitle')}</h3>
        <p>{t('sites.what.language')}</p>
        <h3>{t('sites.what.accountTitle')}</h3>
        <p>{t('sites.what.account')}</p>
        <h3>{t('sites.what.contentTitle')}</h3>
        <p>{t('sites.what.content')}</p>
        <h3>{t('sites.what.skipTitle')}</h3>
        <p>{t('sites.what.skip')}</p>
      </div>
      <div className="btns end">
        <button type="button" className="btn" data-autofocus onClick={onClose}>
          {t('sites.what.ok')}
        </button>
      </div>
    </Modal>
  )
}
