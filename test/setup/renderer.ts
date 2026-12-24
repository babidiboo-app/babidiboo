import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// Each test starts like a fresh window: nothing on screen, nothing remembered (Settings' last tab).
afterEach(() => {
  cleanup()
  sessionStorage.clear()
})
