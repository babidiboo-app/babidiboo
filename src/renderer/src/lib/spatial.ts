// Arrow keys move focus to the nearest control in that direction (port of the demo, quest.js
// keyboard section). Pure geometry here; the listener lives in useSpatialKeys.
export type Arrow = 'ArrowUp' | 'ArrowDown' | 'ArrowLeft' | 'ArrowRight'

export interface Box {
  left: number
  top: number
  right: number
  bottom: number
}

/** Index of the best candidate, or -1. Main-axis distance plus 2.5x the cross-axis offset. */
export function nearest(from: Box, candidates: Box[], key: Arrow): number {
  const cx = (from.left + from.right) / 2
  const cy = (from.top + from.bottom) / 2
  let best = -1
  let bestScore = Infinity
  candidates.forEach((q, i) => {
    const dx = (q.left + q.right) / 2 - cx
    const dy = (q.top + q.bottom) / 2 - cy
    let primary: number
    let cross: number
    if (key === 'ArrowDown') {
      if (q.top < from.bottom - 4 && dy < 8) return
      primary = dy
      cross = Math.abs(dx)
    } else if (key === 'ArrowUp') {
      if (q.bottom > from.top + 4 && dy > -8) return
      primary = -dy
      cross = Math.abs(dx)
    } else if (key === 'ArrowRight') {
      if (dx < 8) return
      primary = dx
      cross = Math.abs(dy)
    } else {
      if (dx > -8) return
      primary = -dx
      cross = Math.abs(dy)
    }
    if (primary <= 0) return
    const score = primary + cross * 2.5
    if (score < bestScore) {
      bestScore = score
      best = i
    }
  })
  return best
}
