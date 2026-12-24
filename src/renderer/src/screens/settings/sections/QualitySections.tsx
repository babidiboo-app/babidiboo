// Quality for Auto, in the three pieces the wizard shows on separate pages and Settings stacks in one block.
import { useTranslation } from 'react-i18next'
import { RESOLUTIONS, type MusicSource } from '@shared/types'
import { CodecProfilePicker } from './CodecProfilePicker'
import { MUSIC_SOURCES } from './choices'
import type { SectionProps } from './types'

type Piece = Pick<SectionProps, 'settings' | 'onPatch'>

/** "Use defaults" / "Customize": the details only show after Customize, nested under it. */
export function VideoQuality({ settings, onPatch }: Piece) {
  const { t } = useTranslation('settings')
  const video = settings.quality.video
  return (
    <div>
      <div role="radiogroup" aria-label={t('quality.video')}>
        <label className="opt2" data-tip={t('tips.video.default')}>
          <input
            type="radio"
            name="video-mode"
            value="default"
            checked={video.mode === 'default'}
            onChange={() => onPatch({ quality: { video: { mode: 'default', codecProfile: 'default', allowLossless: false } } })}
          />
          <span className="t">
            <b>{t('quality.defaults')}</b>
            <small>{t('quality.defaultsSub')}</small>
          </span>
        </label>
        <label className="opt2" data-tip={t('tips.video.custom')}>
          <input type="radio" name="video-mode" value="custom" checked={video.mode === 'custom'} onChange={() => onPatch({ quality: { video: { mode: 'custom' } } })} />
          <span className="t">
            <b>{t('quality.customize')}</b>
          </span>
        </label>
      </div>
      {video.mode === 'custom' ? (
        <div className="nest">
          <CodecProfilePicker value={video.codecProfile} onPick={(codecProfile) => onPatch({ quality: { video: { codecProfile } } })} />
          <label className="opt2" data-tip={t('tips.video.lossless')}>
            <input type="checkbox" checked={video.allowLossless} onChange={(e) => onPatch({ quality: { video: { allowLossless: e.target.checked } } })} />
            <span className="t">
              <b>{t('quality.videoLossless')}</b>
              <small>{t('quality.losslessSub')}</small>
            </span>
          </label>
        </div>
      ) : null}
    </div>
  )
}

/** "Video resolution": one-click choice of how sharp downloads look, separately for Movies and TV Shows. The wizard page already carries this heading. */
export function ResolutionPicker({ settings, onPatch, bare }: Piece & Pick<SectionProps, 'bare'>) {
  const { t } = useTranslation('settings')
  return (
    <div className="blk">
      {bare ? null : <p className="sh">{t('quality.picks')}</p>}
      {(['movies', 'tv'] as const).map((kind) => (
        <div className="line" key={kind}>
          <span className="l" id={`res-label-${kind}`}>
            {t(`quality.${kind}`)}
          </span>
          <div className="seg" role="radiogroup" aria-labelledby={`res-label-${kind}`}>
            {RESOLUTIONS.map((res) => (
              <label className="opt2" key={res} data-tip={t(`tips.resolution.${kind}`)}>
                <input
                  type="radio"
                  name={`res-${kind}`}
                  value={res}
                  checked={settings.quality.video.resolution[kind] === res}
                  onChange={() => onPatch({ quality: { video: { resolution: { [kind]: res } } } })}
                />
                <span className="t">
                  <b>{t(`quality.res.${res}`)}</b>
                </span>
              </label>
            ))}
          </div>
        </div>
      ))}
    </div>
  )
}

/** FLAC may only be ranked while lossless is allowed; switching it off drops it from the list. */
export function rankWithLossless(rank: readonly MusicSource[], allow: boolean): MusicSource[] {
  const without = rank.filter((s) => s !== 'flac')
  return allow ? [...without, 'flac'] : without
}

/** Ranked list order: the user's favourite kind first. Keeps only kinds we know. */
export function movedRank(rank: readonly MusicSource[], index: number, by: -1 | 1): MusicSource[] {
  const to = index + by
  if (to < 0 || to >= rank.length) return [...rank]
  const next = [...rank]
  const [item] = next.splice(index, 1)
  next.splice(to, 0, item!)
  return next
}

export function MusicQuality({ settings, onPatch }: Piece) {
  const { t } = useTranslation('settings')
  const music = settings.quality.music
  const rank = music.rank.filter((s) => MUSIC_SOURCES.includes(s))
  return (
    <div>
      <div role="radiogroup" aria-label={t('quality.music')}>
        <label className="opt2" data-tip={t('tips.music.default')}>
          <input
            type="radio"
            name="music-mode"
            value="default"
            checked={music.mode === 'default'}
            onChange={() => onPatch({ quality: { music: { mode: 'default', allowLossless: false, rank: rankWithLossless(rank, false) } } })}
          />
          <span className="t">
            <b>{t('quality.defaults')}</b>
            <small>{t('quality.musicDefaultsSub')}</small>
          </span>
        </label>
        {music.mode === 'default' ? (
          <div className="nest" role="radiogroup" aria-label={t('quality.musicFirst')}>
            <label className="opt2" data-tip={t('tips.music.firstTorrent')}>
              <input
                type="radio"
                name="music-first"
                value="torrent"
                checked={music.first === 'torrent'}
                onChange={() => onPatch({ quality: { music: { first: 'torrent' } } })}
              />
              <span className="t">
                <b>{t('quality.musicFirstTorrent')}</b>
                <small>{t('quality.musicFirstTorrentSub')}</small>
              </span>
            </label>
            <label className="opt2" data-tip={t('tips.music.firstYoutube')}>
              <input
                type="radio"
                name="music-first"
                value="youtube"
                checked={music.first === 'youtube'}
                onChange={() => onPatch({ quality: { music: { first: 'youtube' } } })}
              />
              <span className="t">
                <b>{t('quality.musicFirstYoutube')}</b>
                <small>{t('quality.musicFirstYoutubeSub')}</small>
              </span>
            </label>
          </div>
        ) : null}
        <label className="opt2" data-tip={t('tips.music.custom')}>
          <input type="radio" name="music-mode" value="custom" checked={music.mode === 'custom'} onChange={() => onPatch({ quality: { music: { mode: 'custom' } } })} />
          <span className="t">
            <b>{t('quality.customize')}</b>
          </span>
        </label>
      </div>
      {music.mode === 'custom' ? (
        <div className="nest">
          <label className="opt2" data-tip={t('tips.music.lossless')}>
            <input
              type="checkbox"
              checked={music.allowLossless}
              onChange={(e) => onPatch({ quality: { music: { allowLossless: e.target.checked, rank: rankWithLossless(rank, e.target.checked) } } })}
            />
            <span className="t">
              <b>{t('quality.musicLossless')}</b>
              <small>{t('quality.musicLosslessSub')}</small>
            </span>
          </label>
          <p className="help">{music.allowLossless ? t('quality.rankHelpLossless') : t('quality.rankHelp')}</p>
          <ol className="rank">
            {rank.map((source, i) => {
              const name = t(`quality.sources.${source}`)
              return (
                <li className="line" key={source}>
                  <span className="l">{i + 1}</span>
                  <span className="grow">{name}</span>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={i === 0}
                    aria-label={t('quality.moveUp', { source: name })}
                    onClick={() => onPatch({ quality: { music: { rank: movedRank(rank, i, -1) } } })}
                  >
                    &#9650;
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={i === rank.length - 1}
                    aria-label={t('quality.moveDown', { source: name })}
                    onClick={() => onPatch({ quality: { music: { rank: movedRank(rank, i, 1) } } })}
                  >
                    &#9660;
                  </button>
                </li>
              )
            })}
          </ol>
        </div>
      ) : null}
    </div>
  )
}
