import { isNativeApp } from '../platform/native'
import { buildApiUrl, getRoleToken, readErrorDetail, type AuthRole } from './apiClient'

/** Where the native apps receive the sign-in result. Must match the intent filter and the backend allowlist. */
export const NATIVE_RETURN_URL = 'com.unitrack.student://auth/callback'
/** The web page that receives the sign-in result, on the app's own origin. */
export const WEB_CALLBACK_PATH = '/auth/callback'

export type AuthReturn =
  | { kind: 'session'; role: AuthRole; token: string }
  | { kind: 'link'; role: AuthRole; link: string }
  | { kind: 'error'; message: string }

let pendingAuthError: string | null = null

/** A failed sign-in is shown on the next sign-in screen, since the redirect lands on the start page. */
export function setPendingAuthError(message: string): void {
  pendingAuthError = message
}

export function takePendingAuthError(): string | null {
  const message = pendingAuthError
  pendingAuthError = null
  return message
}

function isRole(value: string | null): value is AuthRole {
  return value === 'student' || value === 'teacher'
}

/**
 * Reads the result the backend put in the URL fragment. Returns null for any other URL, so ordinary
 * navigation never looks like a sign-in. Only the two return addresses count.
 */
export function parseAuthReturn(href: string): AuthReturn | null {
  const hashIndex = href.indexOf('#')
  if (hashIndex < 0) return null
  const base = href.slice(0, hashIndex)
  const fragment = new URLSearchParams(href.slice(hashIndex + 1))
  const isReturnAddress = base.startsWith(NATIVE_RETURN_URL) || isWebCallbackUrl(base)
  if (!isReturnAddress) return null

  const error = fragment.get('error')
  if (error) return { kind: 'error', message: error }
  const role = fragment.get('role')
  const session = fragment.get('session')
  if (session && isRole(role)) return { kind: 'session', role, token: session }
  const link = fragment.get('link')
  if (link && isRole(role)) return { kind: 'link', role, link }
  return { kind: 'error', message: 'Sign-in did not complete. Try again.' }
}

function isWebCallbackUrl(base: string): boolean {
  if (typeof window === 'undefined' || !window.location) return false
  try {
    const url = new URL(base, window.location.origin)
    return url.origin === window.location.origin && url.pathname === WEB_CALLBACK_PATH
  } catch {
    return false
  }
}

/** The API route that starts sign-in. The backend sends the browser on to Microsoft. */
export function buildLoginPath(returnUrl: string): string {
  return `/api/auth/entra/login?return=${encodeURIComponent(returnUrl)}`
}

/** Starts Microsoft sign-in. Web: the same tab, then back to the callback page. Native: the system browser. */
export async function startMicrosoftLogin(): Promise<void> {
  if (isNativeApp()) {
    const { Browser } = await import('@capacitor/browser')
    await Browser.open({ url: buildApiUrl(buildLoginPath(NATIVE_RETURN_URL)) })
    return
  }
  const returnUrl = `${window.location.origin}${WEB_CALLBACK_PATH}`
  window.location.assign(buildApiUrl(buildLoginPath(returnUrl)))
}

/** Links a first-time Microsoft sign-in to an existing account, using that account's login ID. */
export async function completeLink(
  link: string,
  userId: string,
): Promise<{ token: string; role: AuthRole }> {
  const response = await fetch(buildApiUrl('/api/auth/entra/link'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ link, user_id: userId.trim() }),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not link your account'))
  }
  const body = (await response.json()) as { token?: unknown; role?: unknown }
  if (typeof body.token !== 'string' || typeof body.role !== 'string' || !isRole(body.role)) {
    throw new Error('Could not link your account (unexpected response)')
  }
  return { token: body.token, role: body.role }
}

/** Ends every session of this user on the server. Best effort: the local token is removed either way. */
export async function endServerSession(role: AuthRole): Promise<void> {
  const token = getRoleToken(role)
  if (!token) return
  try {
    await fetch(buildApiUrl('/api/auth/logout'), {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    })
  } catch {
    // Offline logout still clears the local token.
  }
}
