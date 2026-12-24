// The four video format profiles, one pick. Shared by setup (Video quality › Customize) and Settings › Video.
import { useTranslation } from 'react-i18next'
import { CODEC_PROFILES, type CodecProfile } from '@shared/types'
import { PixelIcon, type PixelIconName } from '../../../components/PixelIcon'

const ICON: Record<CodecProfile, PixelIconName> = { compatibility: 'shield', storage: 'chest', default: 'sword', preferStorage: 'gem' }

interface Props {
  value: CodecProfile
  onPick(profile: CodecProfile): void
}

export function CodecProfilePicker({ value, onPick }: Props) {
  const { t } = useTranslation('settings')
  return (
    <div role="radiogroup" aria-label={t('quality.codec')}>
      {CODEC_PROFILES.map((profile) => (
        <label className="opt2" key={profile} data-tip={t(`tips.video.codec.${profile}`)}>
          <input type="radio" name="video-codec" value={profile} checked={value === profile} onChange={() => onPick(profile)} />
          <span className="codec-ico">
            <PixelIcon name={ICON[profile]} size={24} />
          </span>
          <span className="t">
            <b>{t(`quality.codecs.${profile}.name`)}</b>
            <small>{t(`quality.codecs.${profile}.sub`)}</small>
          </span>
        </label>
      ))}
    </div>
  )
}
