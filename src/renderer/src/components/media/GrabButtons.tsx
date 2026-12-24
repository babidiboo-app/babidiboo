// The Download buttons of one item, and everything that replaces them while a download is on its
// way: a busy mark from the press until main answers, then the live status of the item (stage word,
// percentage when there is one). When the download ends the buttons come back; a failed one
// leaves its plain reason beside them. Used by every screen, so the rules live in one place.
import { useTranslation } from 'react-i18next'
import type { GrabTarget } from '@shared/types'
import { useNav } from '../../app/nav'
import { useTargetActivity } from '../../lib/DownloadActivity'
import { failureText, formatEta, formatSpeed, hasPercent, isIndeterminate, percent, pickInText, progressCount, progressText, statusText } from '../../lib/downloadText'
import { useSecondsLeft } from '../../lib/useSecondsLeft'
import { BusyMark } from '../BusyMark'
import { PixelIcon } from '../PixelIcon'
import { SiteSteps } from '../SiteSteps'

interface Props {
  target: GrabTarget
  /** Small buttons (cards, rows). */
  small?: boolean
  /** Icon only (default for small); false shows the words Auto / Interactive. */
  iconOnly?: boolean
  /** Icon next to the words (the big pair on page heads). */
  withIcon?: boolean
  /** Wording for screens that name the action themselves ("Download album"); default Auto. */
  autoLabel?: string
  /** Tooltip of the Auto button; default "Auto: download the best copy". */
  autoTip?: string
  /** Accessible name of an icon-only Auto button; default its tooltip. */
  autoName?: string
  /** False for rows that only have the one download button (a track). */
  interactive?: boolean
  iconSize?: number
  /** Nothing to get yet (not out): both buttons greyed out. */
  disabled?: boolean
  onAuto(): void
  onInteractive(): void
}

export function GrabButtons({ target, small = false, iconOnly = small, withIcon = false, autoLabel, autoTip, autoName, interactive = true, iconSize = 18, disabled = false, onAuto, onInteractive }: Props) {
  const { t, i18n } = useTranslation()
  const { t: td } = useTranslation('downloads')
  const nav = useNav()
  const activity = useTargetActivity(target)
  const size = small ? ' sm' : ''
  const icon = iconOnly ? ' ib' : ''
  const progress = activity.kind === 'pending' ? activity.progress : null
  const secondsLeft = useSecondsLeft(progress?.pickAt ?? null)

  // One <button> stays in the first place whatever it shows, so keyboard focus survives the swap.
  if (activity.kind === 'pending') {
    // What the press is waiting on: who is still out, how many sites are in, and (Auto's wait for a late site) how long until it picks.
    const lines = [progressText(td, progress), progressCount(td, progress), pickInText(td, progress, secondsLeft)].filter((line): line is string => line !== null)
    const text = lines.length > 0 ? lines.join('. ') : t('actions.busy')
    return (
      <button type="button" className={`btn${icon}${size} pri busy${lines.length > 1 ? ' multi' : ''}`} aria-disabled="true" aria-busy="true" aria-label={text} title={text}>
        <BusyMark />
        {lines.length === 0 ? (iconOnly ? null : text) : (
          <span className="busy-lines">
            {lines.map((line) => (
              <span key={line}>{line}</span>
            ))}
            {progress && progress.total >= 2 ? <SiteSteps total={progress.total} done={progress.done} /> : null}
          </span>
        )}
      </button>
    )
  }

  if (activity.kind === 'live') {
    const { row } = activity
    const text = statusText(td, row)
    const details = [text, row.state === 'downloading' && row.speed ? formatSpeed(row.speed, i18n.language) : null, row.state === 'downloading' && row.eta ? formatEta(td, row.eta) : null]
      .filter(Boolean)
      .join(' · ')
    const open = () => nav.tab('downloads')
    return (
      <button type="button" className={`btn${size} live s-${row.state}`} data-stage={row.stage ?? row.state} title={`${details} — ${td('status.open')}`} aria-label={details} onClick={open}>
        {row.state === 'downloading' ? <BusyMark /> : <PixelIcon name={row.state === 'paused' ? 'pause' : 'down'} size={small ? 12 : 14} />}
        <span className="live-text">{text}</span>
        {hasPercent(row) ? (
          <span className="hpbar mini" aria-hidden="true">
            <i style={{ width: `${percent(row.progress)}%` }} />
          </span>
        ) : isIndeterminate(row) ? (
          <span className="hpbar mini wait" aria-hidden="true">
            <i />
          </span>
        ) : null}
      </button>
    )
  }

  const failed = activity.kind === 'failed' ? failureText(td, activity.row) : null
  return (
    <>
      <button type="button" className={`btn${icon}${size} pri`} aria-label={iconOnly ? (autoName ?? autoTip ?? t('actions.autoTip')) : undefined} title={autoTip ?? t('actions.autoTip')} disabled={disabled} onClick={onAuto}>
        {iconOnly ? <PixelIcon name="down" size={iconSize} /> : <>{withIcon ? <PixelIcon name="down" size={18} /> : null}{autoLabel ?? t('actions.auto')}</>}
      </button>
      {interactive ? (
        <button type="button" className={`btn${icon}${size}`} aria-label={iconOnly ? t('actions.interactiveTip') : undefined} title={t('actions.interactiveTip')} disabled={disabled} onClick={onInteractive}>
          {iconOnly ? <PixelIcon name="list" size={iconSize} /> : <>{withIcon ? <PixelIcon name="list" size={18} /> : null}{t('actions.interactive')}</>}
        </button>
      ) : null}
      {failed ? (
        <span className="dl-failed" role="status" title={failed}>
          {td('status.failed', { reason: failed })}
        </span>
      ) : null}
    </>
  )
}
