import { cleanup } from '@testing-library/react'
import { afterEach } from 'vitest'

// jsdom has no modal dialogs: these only open and close, without focus or inertness.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true
}
HTMLDialogElement.prototype.close = function () {
  this.open = false
}

// Each test starts like a fresh window: nothing on screen, nothing remembered (Settings' last tab).
afterEach(() => {
  cleanup()
  sessionStorage.clear()
})
