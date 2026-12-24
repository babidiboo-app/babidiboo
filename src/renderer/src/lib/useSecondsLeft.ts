// Whole seconds left until `deadline` (epoch ms), ticking once a second; null when there is no
// deadline. The interval exists only while there is one, so nothing runs when nothing waits.
import { useEffect, useState } from 'react'

const left = (deadline: number): number => Math.max(0, Math.ceil((deadline - Date.now()) / 1000))

export function useSecondsLeft(deadline: number | null): number | null {
  const [seconds, setSeconds] = useState(() => (deadline === null ? null : left(deadline)))
  useEffect(() => {
    if (deadline === null) {
      setSeconds(null)
      return
    }
    setSeconds(left(deadline))
    const timer = setInterval(() => setSeconds(left(deadline)), 1000)
    return () => clearInterval(timer)
  }, [deadline])
  return seconds
}
