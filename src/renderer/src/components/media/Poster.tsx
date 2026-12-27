import { useCallback, useEffect, useRef, useState } from 'react'

interface Props {
  /** babi-img:// URL, or null/undefined for the plain grey box. */
  src: string | null | undefined
  /** The address is still being asked for (no `src` yet): show "..." rather than the grey box. */
  pending?: boolean
  width?: number
  height?: number
  /** Takes the size its place gives it, the whole picture in view, instead of `width` and `height`. */
  fluid?: boolean
  alt?: string
  /** Ask for the picture only once its box is on screen: in long lists, what the person looks at comes first. */
  whenSeen?: boolean
  /** There is no picture at `src`, or it never answered. */
  onMiss?(): void
}

/** A picture that has not answered after this long shows the grey box; if it arrives later it still replaces it. */
export const POSTER_PATIENCE_MS = 20_000

type State = 'loading' | 'ok' | 'miss'

/**
 * A framed picture box, of a fixed size unless `fluid`. Loading shows "..." while the picture is fetched; a missing or
 * broken one, or one that never answers, is a grey box.
 */
export function Poster(props: Props) {
  // A new picture is a new box: nothing of the previous picture's state can leak into it.
  return <PosterBox key={props.src ?? (props.pending ? 'pending' : '')} {...props} />
}

function PosterBox({ src, pending = false, width, height, fluid = false, alt = '', whenSeen = false, onMiss }: Props) {
  const box = useRef<HTMLSpanElement>(null)
  const [seen, setSeen] = useState(!whenSeen || typeof IntersectionObserver === 'undefined')
  const [state, setState] = useState<State>(src || pending ? 'loading' : 'miss')
  // How many times a dropped picture was asked again. The browser hands one request to every box
  // showing the same address, so a box can receive the drop meant for a page already left; a fresh
  // address (the main process reads only the path) makes it a new request.
  const [again, setAgain] = useState(0)

  const missed = useRef(onMiss)
  missed.current = onMiss
  useEffect(() => {
    if (src && state === 'miss') missed.current?.()
  }, [src, state])

  const answered = useCallback((img: HTMLImageElement) => {
    // 1×1 is the main process's answer for a picture dropped because its page was left
    // (DROPPED_PICTURE in src/main/app/protocol.ts); no real picture is 1×1.
    if (img.naturalWidth === 1 && img.naturalHeight === 1) {
      setAgain((n) => n + 1)
      setState('loading')
    } else setState('ok')
  }, [])

  // A picture the browser already holds (the details page of a poster the list just showed) is
  // finished before React hears about it, and its load event is gone: read the answer off the element.
  const settled = useCallback(
    (img: HTMLImageElement | null) => {
      if (img?.complete) {
        if (img.naturalWidth > 0) answered(img)
        else setState('miss')
      }
    },
    [answered]
  )

  useEffect(() => {
    if (seen) return
    const el = box.current!
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) setSeen(true)
      },
      { root: el.closest('#scroll'), rootMargin: '60px 0px' }
    )
    observer.observe(el)
    return () => observer.disconnect()
  }, [seen])

  useEffect(() => {
    if (!src || !seen) return
    const timer = setTimeout(() => setState((s) => (s === 'loading' ? 'miss' : s)), POSTER_PATIENCE_MS)
    return () => clearTimeout(timer)
  }, [src, seen])

  return (
    <span ref={box} className={`cv ${state}${fluid ? ' fluid' : ''}`} style={fluid ? undefined : { width, height }}>
      {src && seen ? (
        <img
          ref={settled}
          src={again ? `${src}${src.includes('?') ? '&' : '?'}again=${again}` : src}
          alt={alt}
          width={width}
          height={height}
          loading="lazy"
          decoding="async"
          onLoad={(event) => answered(event.currentTarget)}
          onError={() => setState('miss')}
        />
      ) : null}
    </span>
  )
}
