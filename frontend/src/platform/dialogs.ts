import { isNativeApp } from './native'

/** Asks a yes/no question. Uses the native dialog in the app, and window.confirm in the browser. */
export async function confirmAction(message: string): Promise<boolean> {
  if (!isNativeApp()) return window.confirm(message)
  const { Dialog } = await import('@capacitor/dialog')
  const { value } = await Dialog.confirm({ message })
  return value
}
