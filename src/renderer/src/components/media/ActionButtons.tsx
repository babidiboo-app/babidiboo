import type { GrabTarget } from '@shared/types'
import { GrabButtons } from './GrabButtons'
import { useGrab } from './GrabScope'

interface Props {
  target: GrabTarget
  /** Name shown on the Interactive screen while its list loads. */
  title?: string
  /** Icon-only buttons for cards and rows; the big labelled pair for page heads. */
  small?: boolean
  /** Nothing to get yet (not out yet): both buttons greyed out. */
  disabled?: boolean
  /** A book that can also be had read aloud: Auto's window offers it. */
  listen?: boolean
}

/** The two actions of every result: Auto and Interactive. Nothing else (see GrabButtons for what stands in for them). */
export function ActionButtons({ target, title, small = false, disabled = false, listen = false }: Props) {
  const grab = useGrab()
  return (
    <GrabButtons
      target={target}
      small={small}
      withIcon={!small}
      disabled={disabled}
      onAuto={() => void grab.auto(target, { listen })}
      onInteractive={() => grab.interactive(target, title ? { title } : undefined)}
    />
  )
}
