import { Capacitor } from '@capacitor/core'

/**
 * True inside the Capacitor iOS and Android shells. False in browsers and in Node tests, where the
 * web behaviour applies. Native-only plugins are imported lazily, so the web build never runs them.
 */
export function isNativeApp(): boolean {
  return Capacitor.isNativePlatform()
}
