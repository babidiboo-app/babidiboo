import { useCallback, useState } from 'react'

// Screens remount when the user goes into a details page and back. Search screens keep what the
// user typed and found here so Back lands on the same results.
const memory = new Map<string, unknown>()

/** useState that survives the screen being unmounted. `key` names the screen, e.g. "movies.search". */
export function useRemembered<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, set] = useState<T>(() => (memory.has(key) ? (memory.get(key) as T) : initial))
  const update = useCallback(
    (next: T) => {
      memory.set(key, next)
      set(next)
    },
    [key]
  )
  return [value, update]
}

/** For tests. */
export function forgetEverything(): void {
  memory.clear()
}
