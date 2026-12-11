import { NATIVE_RETURN_URL } from '../services/authService'
import { isNativeApp } from './native'

/**
 * Native only. Calls onUrl with the sign-in return address when the OS opens the app with it
 * (the system browser redirects to com.unitrack.student://auth/callback). Returns an unsubscribe.
 */
export async function listenForNativeAuthReturn(onUrl: (url: string) => void): Promise<() => void> {
  if (!isNativeApp()) return () => {}
  const { App } = await import('@capacitor/app')
  const handle = await App.addListener('appUrlOpen', ({ url }) => {
    if (url.startsWith(NATIVE_RETURN_URL)) onUrl(url)
  })
  return () => void handle.remove()
}

/** Native only. Closes the system browser that showed Microsoft sign-in. */
export async function closeAuthBrowser(): Promise<void> {
  if (!isNativeApp()) return
  try {
    const { Browser } = await import('@capacitor/browser')
    await Browser.close()
  } catch {
    // Already closed by the OS when the app was reopened.
  }
}
