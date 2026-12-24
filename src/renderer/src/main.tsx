import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './styles/quest.css'
import './styles/skin.css'
import './styles/shell.css'
import './components/media/media.css'
import { App } from './App'
import { reportError } from './lib/reportError'

// A crash that no screen caught still reaches main's log.
window.addEventListener('error', (event) => reportError(event.error ?? event.message, 'uncaught'))
window.addEventListener('unhandledrejection', (event) => reportError(event.reason, 'unhandled rejection'))

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
)
