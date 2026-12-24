import { PixelIcon } from '../PixelIcon'

interface Props {
  /** 0–10, null = not rated yet. */
  value: number | null
  /** Text after the number ("out of 10"). Omit on cards. */
  suffix?: string
  /** Text when there is no rating ("Not rated yet"). */
  none: string
}

export function Rating({ value, suffix, none }: Props) {
  if (value === null || value <= 0) return <span>{none}</span>
  return (
    <span className="stars">
      <PixelIcon name="star" size={13} />
      {value.toFixed(1)}
      {suffix ? ` ${suffix}` : ''}
    </span>
  )
}
