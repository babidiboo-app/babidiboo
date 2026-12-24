// "Keep which languages?" (SPEC › Keeping only some languages): opens by itself when a film or episode is ready with
// languages beyond the ones asked for, or tracks without a clear name. It shows what this download was asked for next
// to what the copy has; every spoken language and subtitle of the file is ticked as the request would keep it and
// says whether it was asked for. It closes only on an answer: ask me later, leave the file as it is, or remove what
// is not ticked. The picture is always kept; at least one spoken language stays.
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { canKeep, dropsSomething, resolveLanguageRequest } from '@shared/tracks'
import type { AudioPreference, LanguageRequest, MediaTrack, TrackChoice } from '@shared/types'
import { formatSize } from '../../components/media/format'
import { LanguageLabel, endonym, orderLanguages } from '../../components/LanguageLabel'
import { languageList } from '../../lib/downloadText'
import { Modal } from '../settings/Modal'

interface Props {
  choice: TrackChoice
  onKeep(keep: number[], sameForOthers: boolean): void
  onKeepAll(sameForOthers: boolean): void
  /** "Ask me later": nothing changes, the window comes back by itself. */
  onLater(): void
}

/** Tracks in the one language order (known languages first), file order among equals; unnamed ones last. */
function inLanguageOrder(tracks: readonly MediaTrack[]): MediaTrack[] {
  const order = orderLanguages([...new Set(tracks.flatMap((t) => (t.language ? [t.language] : [])))])
  const rank = (t: MediaTrack) => (t.language ? order.indexOf(t.language) : order.length)
  return [...tracks].sort((a, b) => rank(a) - rank(b) || a.index - b.index)
}

/**
 * The request with 'original' named by the title's own language when known ("ja"), even one the app has no choice
 * for; listed both as 'original' and by its name ("fr"), it is one language.
 */
interface Asked {
  audio: { lang: string; need: LanguageRequest['audio'][number]['need'] }[]
  playsFirst: string
  subtitles: readonly string[]
}
function namedRequest(request: LanguageRequest, original: string | null): Asked {
  const asked = resolveLanguageRequest(request, original)
  const as = (lang: AudioPreference): string => (lang === 'original' && original ? original : lang)
  return { audio: asked.audio.map((a) => ({ lang: as(a.lang), need: a.need })), playsFirst: as(asked.playsFirst), subtitles: asked.subtitles }
}

const spokenName = (t: TFunction, lang: string) => (lang === 'original' ? t('tracks.original') : endonym(lang))

/** "English (must, plays first) · Français (nice to have) · Français subtitles". */
function askedText(t: TFunction, asked: Asked): string {
  const spoken = asked.audio.map((a) => {
    const need = a.lang === asked.playsFirst ? `${a.need}First` : a.need
    return t(`tracks.need.${need}`, { language: spokenName(t, a.lang) })
  })
  const subtitles = asked.subtitles.map((code) => t('tracks.subtitlesOf', { language: endonym(code) }))
  return [...spoken, ...subtitles].join(' · ')
}

export function TrackPicker({ choice, onKeep, onKeepAll, onLater }: Props) {
  const { t, i18n } = useTranslation('downloads')
  const [keep, setKeep] = useState<number[]>(choice.keep)
  const [same, setSame] = useState(true)
  const asked = namedRequest(choice.asked, choice.original)
  const audio = inLanguageOrder(choice.tracks.filter((track) => track.kind === 'audio'))
  const subtitles = inLanguageOrder(choice.tracks.filter((track) => track.kind === 'subtitle'))
  const noAudio = audio.length > 0 && !audio.some((track) => keep.includes(track.index))
  const drops = dropsSomething(choice.tracks, keep)
  const toggle = (index: number, on: boolean) => setKeep((now) => (on ? [...now, index] : now.filter((i) => i !== index)))
  const sameForOthers = choice.sameIn > 0 && same
  // The original language could not be named: no spoken track can be said to be outside the request.
  const unknownOriginal = asked.audio.some((a) => a.lang === 'original')

  const copyAudio = [...new Set(audio.flatMap((track) => (track.language ? [track.language] : [])))]
  const copySubtitles = [...new Set(subtitles.flatMap((track) => (track.language ? [track.language] : [])))]
  const has = [
    ...orderLanguages(copyAudio).map(endonym),
    ...(audio.some((track) => !track.language) ? [t('tracks.unstated')] : []),
    ...(copySubtitles.length > 0 ? [t('tracks.subtitlesIn', { languages: languageList(copySubtitles, i18n.language) })] : [])
  ].join(' · ')

  const missing = (need: 'must' | 'nice') => asked.audio.filter((a) => a.need === need && a.lang !== 'original' && !copyAudio.includes(a.lang)).map((a) => a.lang)
  const missingMust = missing('must')
  const missingNice = missing('nice')
  const legend = [
    missingNice.length > 0 ? t('tracks.missingNice', { count: missingNice.length, languages: languageList(missingNice, i18n.language) }) : null,
    missingMust.length > 0
      ? t('tracks.missingMust', { count: missingMust.length, languages: languageList(missingMust, i18n.language) })
      : missingNice.length > 0
        ? t('tracks.nothingMissing')
        : null
  ].filter(Boolean)

  const tagOf = (track: MediaTrack): string | null => {
    if (!track.language) return null
    if (track.kind === 'subtitle') return asked.subtitles.some((code) => code === track.language) ? t('tracks.tag.asked') : t('tracks.tag.notAsked')
    if (asked.audio.some((a) => a.lang === track.language)) return asked.playsFirst === track.language ? t('tracks.tag.askedFirst') : t('tracks.tag.asked')
    return unknownOriginal ? null : t('tracks.tag.notAsked')
  }

  const line = (track: MediaTrack) => {
    const named = choice.renames ? choice.names[track.index] : undefined
    // The name the file gives it now, when the new one differs ("AC3 5.1 @ 640 Kbps" becomes "English 5.1").
    const was = named && track.title && track.title !== named ? t('tracks.was', { name: track.title }) : null
    const note = [tagOf(track), named ? t('tracks.named', { name: named }) : null, was, track.forced ? t('tracks.forced') : null].filter(Boolean).join(' · ')
    return (
      <label className="opt2" key={track.index}>
        <input type="checkbox" checked={keep.includes(track.index)} onChange={(e) => toggle(track.index, e.target.checked)} />
        <span className="t">
          <b>{track.language ? <LanguageLabel code={track.language} /> : (track.title ?? t('tracks.unnamed'))}</b>
          {note ? <small>{note}</small> : null}
        </span>
      </label>
    )
  }

  const text = dropsSomething(choice.tracks, choice.keep) ? undefined : t('tracks.textNames', { name: choice.fileName })
  return (
    // Escape and a click outside do nothing: the window asks for an answer ("Ask me later" is one).
    <Modal title={t('tracks.title', { title: choice.title })} text={text} onClose={() => undefined}>
      <dl className="cmp">
        <dt>{t('tracks.asked')}</dt>
        <dd>{askedText(t, asked)}</dd>
        <dt>{t('tracks.has')}</dt>
        <dd>{has}</dd>
      </dl>
      {audio.length > 0 ? (
        <section aria-label={t('tracks.audio')}>
          <h3 className="uh">{t('tracks.audio')}</h3>
          {audio.map(line)}
        </section>
      ) : null}
      {subtitles.length > 0 ? (
        <section aria-label={t('tracks.subtitles')}>
          <h3 className="uh">{t('tracks.subtitles')}</h3>
          {subtitles.map(line)}
        </section>
      ) : null}
      {legend.length > 0 ? <p className="mute">{legend.join(' ')}</p> : null}
      <p className="mute">{t('tracks.picture')}</p>
      {choice.renames ? <p className="mute">{t('tracks.names')}</p> : null}
      {noAudio ? <p role="alert">{t('tracks.needAudio')}</p> : null}
      {choice.sameIn > 0 ? (
        <label className="opt2">
          <input type="checkbox" checked={same} onChange={(e) => setSame(e.target.checked)} />
          <span className="t">
            <b>{t('tracks.same', { count: choice.sameIn })}</b>
          </span>
        </label>
      ) : null}
      {choice.sharing ? <p className="mute">{t('tracks.sharing')}</p> : null}
      {choice.lowSpace ? <p className="mute">{t('tracks.lowSpace', { size: formatSize(choice.sizeBytes, i18n.language) })}</p> : null}
      <div className="btns end">
        <button type="button" className="btn" onClick={onLater}>
          {t('tracks.later')}
        </button>
        <button type="button" className="btn" onClick={() => onKeepAll(sameForOthers)}>
          {t('tracks.keepAll')}
        </button>
        <button
          type="button"
          className="btn pri"
          data-autofocus
          disabled={!canKeep(choice.tracks, keep, choice.renames)}
          onClick={() => onKeep(keep, sameForOthers)}
        >
          {drops ? t('tracks.confirm') : t('tracks.confirmNames')}
        </button>
      </div>
    </Modal>
  )
}
