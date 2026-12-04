import { isNativeApp } from './native'

/**
 * Calls `onResume` each time the app comes back to the foreground. Native apps suspend JavaScript
 * timers and sockets in the background, so this is when they need to catch up. Returns a cleanup.
 */
export function onAppResume(onResume: () => void): () => void {
  if (isNativeApp()) {
    let removed = false
    let remove: (() => void) | null = null
    void import('@capacitor/app').then(({ App }) => {
      void App.addListener('appStateChange', ({ isActive }) => {
        if (isActive) onResume()
      }).then((handle) => {
        if (removed) void handle.remove()
        else remove = () => void handle.remove()
      })
    })
    return () => {
      removed = true
      remove?.()
    }
  }

  if (typeof document === 'undefined') return () => {}
  const handleVisibility = () => {
    if (document.visibilityState === 'visible') onResume()
  }
  document.addEventListener('visibilitychange', handleVisibility)
  return () => document.removeEventListener('visibilitychange', handleVisibility)
}
