import { isNativeApp } from '../platform/native'
import type { AttendanceStatus } from '../types/roster'
import { readValue, removeValue, writeValue } from './keyValueStore'

// The Bearer token is a signed session issued after Microsoft sign-in (see backend/session_tokens.py).
// It is stored per role, so the student and teacher views can be signed in at the same time.

export type AuthRole = 'student' | 'teacher'

// Each view keeps its own ID. Opening the teacher view must not replace the
// student's ID, and the reverse. The student key is unchanged, so saved
// student sessions keep working.
const AUTH_TOKEN_STORAGE_KEYS: Record<AuthRole, string> = {
  student: 'unitrack.auth.token',
  teacher: 'unitrack.auth.teacher.token',
}
export const AUTH_TOKEN_STORAGE_KEY = AUTH_TOKEN_STORAGE_KEYS.student

/**
 * True on the teacher page: /teacher, #teacher, ?view=teacher or ?role=teacher (the same rule App routes by).
 * The native apps are student-only, so they never show the teacher page.
 */
export function isTeacherViewLocation(): boolean {
  if (isNativeApp()) return false
  if (typeof window === 'undefined' || !window.location) return false
  const { pathname = '', hash = '', search = '' } = window.location
  const params = new URLSearchParams(search)
  return (
    pathname.startsWith('/teacher') ||
    hash.startsWith('#teacher') ||
    params.get('view') === 'teacher' ||
    params.get('role') === 'teacher'
  )
}

/** The role of the view on screen. Stored tokens are read and written for this role only. */
export function currentAuthRole(): AuthRole {
  return isTeacherViewLocation() ? 'teacher' : 'student'
}

export class MissingCredentialsError extends Error {
  constructor(message = 'Sign in with Microsoft to continue.') {
    super(message)
    this.name = 'MissingCredentialsError'
  }
}

export function getRoleToken(role: AuthRole): string | null {
  const raw = readValue(AUTH_TOKEN_STORAGE_KEYS[role])
  const trimmed = raw?.trim()
  return trimmed ? trimmed : null
}

export function saveRoleToken(role: AuthRole, token: string): void {
  const trimmed = token.trim()
  if (trimmed) {
    writeValue(AUTH_TOKEN_STORAGE_KEYS[role], trimmed)
  } else {
    removeValue(AUTH_TOKEN_STORAGE_KEYS[role])
  }
}

export function clearRoleToken(role: AuthRole): void {
  removeValue(AUTH_TOKEN_STORAGE_KEYS[role])
}

/** The token of the view on screen. */
export function getAuthToken(): string | null {
  return getRoleToken(currentAuthRole())
}

export function saveAuthToken(token: string): void {
  saveRoleToken(currentAuthRole(), token)
}

export function clearAuthToken(): void {
  clearRoleToken(currentAuthRole())
}

export function requireAuthToken(explicitToken?: string): string {
  const candidate = (explicitToken ?? getAuthToken() ?? '').trim()
  if (!candidate) {
    throw new MissingCredentialsError()
  }
  return candidate
}

export function buildApiUrl(path: string): string {
  const base = import.meta.env?.VITE_API_BASE_URL?.trim() ?? ''
  if (!base) return path
  const normalizedBase = base.replace(/\/+$/, '')
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  return `${normalizedBase}${normalizedPath}`
}

export async function readErrorDetail(
  response: Response,
  fallbackMessage: string,
): Promise<string> {
  try {
    const body = (await response.json()) as { detail?: unknown; message?: unknown } | null
    if (body && typeof body === 'object') {
      if (typeof body.detail === 'string' && body.detail.trim()) {
        return `${fallbackMessage} (HTTP ${response.status}): ${body.detail.trim()}`
      }
      if (typeof body.message === 'string' && body.message.trim()) {
        return `${fallbackMessage} (HTTP ${response.status}): ${body.message.trim()}`
      }
    }
  } catch {
    // Ignore non-JSON error bodies and fall back to status code.
  }

  return `${fallbackMessage} (HTTP ${response.status})`
}

export function isAttendanceStatus(value: unknown): value is AttendanceStatus {
  return value === 'Pending' || value === 'Present' || value === 'Left Early'
}
