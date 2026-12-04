import { isNativeApp } from '../platform/native'

/**
 * Small key-value storage for the app. Reads are synchronous, so existing callers keep working.
 *
 * - Browser: localStorage, as before.
 * - Native: values are loaded once by `hydrateKeyValueStore()` before the first render, kept in
 *   memory, and written through to the platform store. Session tokens go to the Keychain or
 *   Keystore (secure storage). Other values go to Preferences.
 */

/** Every key the app persists. Native hydration reads exactly these keys. */
export const SESSION_KEYS = ['unitrack.auth.token', 'unitrack.auth.teacher.token'] as const
export const PREFERENCE_KEYS = ['unitrack.student.config', 'unitrack.news.last_seen_id'] as const

const SECURE_KEYS: ReadonlySet<string> = new Set<string>(SESSION_KEYS)
const cache = new Map<string, string>()

function webStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null
  } catch {
    return null
  }
}

async function loadNative(): Promise<void> {
  const [{ SecureStorage }, { Preferences }] = await Promise.all([
    import('@aparajita/capacitor-secure-storage'),
    import('@capacitor/preferences'),
  ])
  for (const key of SESSION_KEYS) {
    const value = await SecureStorage.getItem(key)
    if (value !== null) cache.set(key, value)
  }
  for (const key of PREFERENCE_KEYS) {
    const { value } = await Preferences.get({ key })
    if (value !== null) cache.set(key, value)
  }
}

/** Loads native values into memory. Call once, before the first render. Does nothing on the web. */
export async function hydrateKeyValueStore(): Promise<void> {
  if (!isNativeApp()) return
  await loadNative()
}

function persistNative(key: string, value: string | null): void {
  void (async () => {
    try {
      if (SECURE_KEYS.has(key)) {
        const { SecureStorage } = await import('@aparajita/capacitor-secure-storage')
        if (value === null) await SecureStorage.removeItem(key)
        else await SecureStorage.setItem(key, value)
      } else {
        const { Preferences } = await import('@capacitor/preferences')
        if (value === null) await Preferences.remove({ key })
        else await Preferences.set({ key, value })
      }
    } catch (error) {
      // The in-memory value still works for this session; the next launch will not have it.
      console.warn(`Could not save ${key}`, error)
    }
  })()
}

export function readValue(key: string): string | null {
  if (isNativeApp()) return cache.get(key) ?? null
  return webStorage()?.getItem(key) ?? null
}

export function writeValue(key: string, value: string): void {
  if (isNativeApp()) {
    cache.set(key, value)
    persistNative(key, value)
    return
  }
  try {
    webStorage()?.setItem(key, value)
  } catch {
    // Storage blocked or full: the value is simply not kept.
  }
}

export function removeValue(key: string): void {
  if (isNativeApp()) {
    cache.delete(key)
    persistNative(key, null)
    return
  }
  try {
    webStorage()?.removeItem(key)
  } catch {
    // Storage blocked: nothing to remove.
  }
}
