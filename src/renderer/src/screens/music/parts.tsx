// Building blocks shared by the four music screens (cover, marks, labels, back link, modal, loader).
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { AppError } from '@shared/errors'
import type { AlbumKind, Mark, SongKind } from '@shared/types'
import { useNav } from '../../app/nav'
import { Poster } from '../../components/media/Poster'
import { PixelIcon } from '../../components/PixelIcon'
import { on } from '../../lib/babi'
import { reportError } from '../../lib/reportError'
import { chipClass } from './format'

/**
 * A square cover: "..." while it loads, plain grey box when there is none. The shared Poster box, so
 * a cover the browser already holds shows at once and a dropped one is asked again.
 */
export function Cover({ src, size, alt = '' }: { src: string | null; size: number; alt?: string }) {
  return <Poster src={src} width={size} height={size} alt={alt} />
}

export function MarkBadge({ mark }: { mark: Mark }) {
  const { t } = useTranslation()
  if (mark === 'none') return null
  return (
    <span className={`mark ${mark === 'downloaded' ? 'dl' : 'part'}`}>
      <PixelIcon name={mark === 'downloaded' ? 'check' : 'half'} size={10} />
      {t(`common:marks.${mark}`)}
    </span>
  )
}

/** Coloured label of a version or release kind; originals and studio albums carry none. */
export function KindChip({ kind }: { kind: SongKind | AlbumKind }) {
  const { t } = useTranslation('music')
  if (kind === 'Original' || kind === 'Studio') return null
  return <span className={`chip ${chipClass(kind)}`}>{t(`kind.${kind}`, { defaultValue: kind })}</span>
}

/** The pixel hand that shows which row the keyboard is on. */
export function Cursor() {
  return <span className="cur" aria-hidden="true" />
}

export function BackLink() {
  const { t } = useTranslation()
  const nav = useNav()
  const from = String(nav.place.params.from ?? 'music')
  return (
    <p>
      <button className="btn sm" title={t('back.tip')} onClick={nav.back}>
        {t('back.to', { place: t(`back.places.${from}`, { defaultValue: t('back.places.music') }) })}
      </button>
    </p>
  )
}

/** Plain message for a failed call, in the user's words. */
export function errorText(error: unknown, t: (key: string) => string): string {
  reportError(error)
  if (error instanceof AppError) {
    if (error.code === 'NETWORK') return t('common:errors.network')
    if (error.code === 'SERVICE_BUSY') return t('common:errors.busy')
    if (error.code === 'NOT_IMPLEMENTED') return t('common:errors.notBuilt')
  }
  return t('common:errors.generic')
}

export function ErrorNote({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation('music')
  return (
    <div className="note" role="alert">
      <p>{errorText(error, t)}</p>
      {onRetry ? (
        <p>
          <button className="btn sm" onClick={onRetry}>
            {t('retry')}
          </button>
        </p>
      ) : null}
    </div>
  )
}

/**
 * The call was dropped because another music page opened since (AppError 'CANCELLED'): nothing went
 * wrong, and the page that asked is no longer the one in view.
 */
export const isCancelled = (error: unknown): boolean => error instanceof AppError && error.code === 'CANCELLED'

/**
 * The status line of a page still loading. When MusicBrainz answers "busy" the app pauses and asks
 * again on its own; the line then says so, calmly, instead of a bare "Loading…".
 */
export function Waiting({ text, className = 'empty' }: { text: string; className?: string }) {
  const { t } = useTranslation('music')
  const [busy, setBusy] = useState(false)
  useEffect(() => on('music.busy', (event) => setBusy(event.busy)), [])
  return (
    <p className={className} role="status">
      {busy ? t('busyRetrying') : text}
    </p>
  )
}

export interface Loaded<T> {
  data: T | null
  error: unknown
  loading: boolean
  reload(): void
}

/** Runs `load` on mount and whenever `key` changes; late answers of an older key are dropped. */
export function useLoad<T>(load: () => Promise<T>, key: string): Loaded<T> {
  const [state, setState] = useState<{ data: T | null; error: unknown; loading: boolean }>({
    data: null,
    error: null,
    loading: true
  })
  const [attempt, setAttempt] = useState(0)
  const latest = useRef(load)
  latest.current = load
  useEffect(() => {
    let current = true
    setState({ data: null, error: null, loading: true })
    latest.current().then(
      (data) => current && setState({ data, error: null, loading: false }),
      // Dropped for a newer page: keep "loading" rather than show a failure nobody caused.
      (error: unknown) => current && !isCancelled(error) && setState({ data: null, error, loading: false })
    )
    return () => {
      current = false
    }
  }, [key, attempt])
  const reload = useCallback(() => setAttempt((n) => n + 1), [])
  return { ...state, reload }
}

interface ModalProps {
  title: string
  narrow?: boolean
  onClose(): void
  children: ReactNode
}

/** Box over a plain dark scrim: Escape, Cancel or a click outside closes it; focus returns after. */
export function Modal({ title, narrow, onClose, children }: ModalProps) {
  const { t } = useTranslation()
  const box = useRef<HTMLDivElement>(null)
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const [opener] = useState(() => document.activeElement as HTMLElement | null)

  useEffect(() => {
    const app = document.getElementById('app')
    app?.setAttribute('inert', '')
    box.current?.querySelector<HTMLElement>('[data-first], button')?.focus()
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      closeRef.current()
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      app?.removeAttribute('inert')
      if (opener?.isConnected) opener.focus()
    }
  }, [opener])

  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={box} className={`win modal${narrow ? ' narrow' : ''}`} role="dialog" aria-modal="true" aria-label={title}>
        <h2 className="title">{title}</h2>
        {children}
        <div className="btns end">
          <button className="btn" onClick={onClose}>
            {t('actions.cancel')}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}
