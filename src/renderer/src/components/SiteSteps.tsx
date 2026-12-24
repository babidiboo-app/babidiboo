/**
 * A thin stepped bar, one segment per site, filled as each answers, fails or is given up on. Plain
 * squares in whole steps: no tween, no glow, and nothing moves on its own (SPEC: Searching the sites).
 * Decorative: the count beside it says the same in words.
 */
export function SiteSteps({ total, done }: { total: number; done: number }) {
  return (
    <span className="steps" aria-hidden="true">
      {Array.from({ length: total }, (_, i) => (
        <i key={i} className={i < done ? 'on' : undefined} />
      ))}
    </span>
  )
}
