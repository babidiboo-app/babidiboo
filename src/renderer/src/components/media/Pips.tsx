interface Props {
  filled: number
  max: number
  risky?: boolean
}

export function Pips({ filled, max, risky = false }: Props) {
  return (
    <span className={risky ? 'pips risk' : 'pips'} aria-hidden="true">
      {Array.from({ length: max }, (_, i) => (
        <i key={i} className={i < filled ? 'f' : ''} />
      ))}
    </span>
  )
}
