/**
 * A stepped pixel indicator: one lit square walks the four corners of a 2×2 block, in whole steps
 * (steps(1) keyframes, no tween, no glow). It exists only while a request or a stage is in progress,
 * and it stands still when the system asks for reduced motion (quest.css switches animations off).
 */
export function BusyMark() {
  return <span className="busy-mark" aria-hidden="true" />
}
