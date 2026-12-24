// What a download row says about itself, in plain words. One place, so the Downloads list and the
// status shown in place of a Download button never disagree.
import type { TFunction } from 'i18next'
import type { DownloadRow } from '@shared/types'
import { endonym, orderLanguages } from '../components/LanguageLabel'
import type { GrabProgress } from './DownloadActivity'

/**
 * Over and Complete. A finished film or episode whose language step is still open (checking its files, waiting for
 * the person's choice, removing languages) is not, even though its files are in place and playable.
 */
export function isFinished(row: Pick<DownloadRow, 'state' | 'extraLanguages'>): boolean {
  return row.state === 'done' && row.extraLanguages === null
}

/** "Italiano and Español", each language in its own name, in the one language order. */
export function languageList(codes: readonly string[], language: string): string {
  return new Intl.ListFormat(language, { type: 'conjunction' }).format(orderLanguages(codes).map(endonym))
}

export function percent(progress: number): number {
  return Number.isFinite(progress) ? Math.round(Math.min(1, Math.max(0, progress)) * 100) : 0
}

/** A percentage means bytes are flowing (or a broken picture is being re-encoded); every stage before that has no honest number. */
export function hasPercent(row: Pick<DownloadRow, 'state' | 'stage' | 'progress'>): boolean {
  const measured = row.stage === null || row.stage === 'downloading' || row.stage === 'toService' || row.stage === 'fixing'
  return row.state === 'downloading' && measured && row.progress > 0
}

/** Working on it, but there is nothing to measure yet (or any more): the bar shows "busy", not a frozen 0 %. */
export function isIndeterminate(row: Pick<DownloadRow, 'state' | 'stage' | 'progress'>): boolean {
  return row.state === 'downloading' && !hasPercent(row)
}

/** `t` is the downloads namespace. */
export function serviceName(t: TFunction, row: Pick<DownloadRow, 'service'>): string {
  return row.service ? t(`service.${row.service}`) : t('service.unknown')
}

/** The one phrase for what the row is doing right now ("Connecting to sharers", "Downloaded, waiting for you"). */
export function stageText(t: TFunction, row: DownloadRow): string {
  if (row.brokenCopy) return t('brokenCopy.question')
  if (row.loginAsked) return t('loginAsked.question')
  if (row.state === 'waiting') return row.stage === 'busyLater' ? t('stage.busyLater') : t('state.waiting')
  const step = row.state === 'done' ? row.extraLanguages : null
  if (step) return t(step.state === 'working' ? (step.drops.length > 0 ? 'step.removing' : 'step.naming') : `step.${step.state}`)
  if (row.state !== 'downloading') return t(`state.${row.state}`)
  // On a debrid service the sharers are the service's to find, not this computer's.
  if (row.stage === 'connecting' && row.service) return t('stage.serviceConnecting', { service: serviceName(t, row) })
  return row.stage ? t(`stage.${row.stage}`, { service: serviceName(t, row) }) : t('state.downloading')
}

/**
 * "Next copy in 8 min if nothing starts" while a copy waits for its first byte, "… if it stays stuck" once it has
 * stood still after starting. Null while bytes flow (or before the method says when it gives up). `secondsLeft`
 * ticks in the screen.
 */
export function giveUpText(t: TFunction, row: Pick<DownloadRow, 'nextCopy' | 'progress'>, secondsLeft: number | null): string | null {
  if (secondsLeft === null) return null
  const count = Math.max(1, Math.ceil(secondsLeft / 60))
  const key = row.nextCopy ? 'nextCopy' : 'giveUp'
  return t(row.progress > 0 ? `stage.${key}Stuck` : `stage.${key}In`, { count })
}

/** Stage phrase with the percentage when there is one: "Downloading 42%", "Fixing the picture 94%", "Preparing the file". */
export function statusText(t: TFunction, row: DownloadRow): string {
  if (row.state === 'downloading' && (row.stage === 'downloading' || row.stage === null) && hasPercent(row))
    return t('status.downloadingPercent', { percent: percent(row.progress) })
  if (row.stage === 'fixing' && hasPercent(row)) return t('status.fixingPercent', { percent: percent(row.progress) })
  return stageText(t, row)
}

/**
 * What main says a pressed Auto button is doing before anything is queued ("Searching for a copy",
 * "Waiting for 1337x"); null until it says. One or two sites still out are named; more than that is just "searching".
 */
export function progressText(t: TFunction, progress: GrabProgress | null): string | null {
  if (!progress) return null
  const out = progress.phase === 'waiting' ? progress.checks : progress.searching
  return out.length > 0 && out.length <= 2 ? t('stage.waitingForSites', { sites: out.join(', ') }) : t('stage.searching')
}

/** "3 of 5 sites answered"; null for one site (or none): a count of one is noise. */
export function progressCount(t: TFunction, progress: GrabProgress | null): string | null {
  return progress && progress.total >= 2 ? t('stage.sitesAnswered', { count: progress.done, total: progress.total }) : null
}

/** "Picking in 24 s if 1337x doesn't answer": the time Auto still gives the sites waiting for their check; null outside that wait. */
export function pickInText(t: TFunction, progress: GrabProgress | null, seconds: number | null): string | null {
  if (!progress || seconds === null || progress.checks.length === 0) return null
  return t('stage.pickIn', { count: progress.checks.length, seconds, sites: progress.checks.join(', ') })
}

export function failureText(t: TFunction, row: DownloadRow): string {
  return t(`failure.${row.failure ?? 'unknown'}`, { service: serviceName(t, row) })
}

/** "4.2 MB/s", "380 kB/s" in the app language. */
export function formatSpeed(bytesPerSecond: number, language: string): string {
  const mb = bytesPerSecond / 1e6
  const unit = mb >= 1 ? 'megabyte-per-second' : 'kilobyte-per-second'
  const value = mb >= 1 ? mb : Math.max(1, bytesPerSecond / 1e3)
  return new Intl.NumberFormat(language, { style: 'unit', unit, unitDisplay: 'short', maximumFractionDigits: mb >= 1 ? 1 : 0 }).format(value)
}

/** "12 min left", "1 h 05 min left". */
export function formatEta(t: TFunction, seconds: number): string {
  const s = Math.max(1, Math.round(seconds))
  if (s >= 3600) return t('eta.hours', { h: Math.floor(s / 3600), m: String(Math.floor((s % 3600) / 60)).padStart(2, '0') })
  if (s >= 60) return t('eta.minutes', { m: Math.round(s / 60) })
  return t('eta.seconds', { s })
}
