import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.tsx'
import { installNativeLinkHandling } from './platform/external'
import { hydrateKeyValueStore } from './services/keyValueStore'
import { initNativeNotifications } from './services/notificationService'

// A failed native startup step is logged and skipped, so the app still opens.
function settle(step: Promise<void>): Promise<void> {
  return step.catch((err: unknown) => {
    console.warn('Native startup step failed', err)
  })
}

async function startApp(): Promise<void> {
  // Native only: loads stored sessions and the notification permission before the first render,
  // because the app reads them synchronously.
  await settle(hydrateKeyValueStore())
  await settle(initNativeNotifications())
  installNativeLinkHandling()

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  )
}

void startApp()
