import type { AttendanceStatus } from '../types/roster'

// TODO: replace with a real JWT once login exists. FastAPI currently treats
// the raw Bearer token value as the user's UUID.

export type AuthRole = 'student' | 'teacher'

// Each view keeps its own ID. Opening the teacher view must not replace the
// student's ID, and the reverse. The student key is unchanged, so saved
// student sessions keep working.
const AUTH_TOKEN_STORAGE_KEYS: Record<AuthRole, string> = {
  student: 'unitrack.auth.token',
  teacher: 'unitrack.auth.teacher.token',
}
export const AUTH_TOKEN_STORAGE_KEY = AUTH_TOKEN_STORAGE_KEYS.student

/** True on the teacher page: /teacher, #teacher, ?view=teacher or ?role=teacher (the same rule App routes by). */
export function isTeacherViewLocation(): boolean {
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

function activeStorageKey(): string {
  return AUTH_TOKEN_STORAGE_KEYS[currentAuthRole()]
}

export class MissingCredentialsError extends Error {
  constructor(
    message = 'Missing student credentials. Enter your student ID token in configuration.',
  ) {
    super(message)
    this.name = 'MissingCredentialsError'
  }
}

export function getAuthToken(): string | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  const raw = window.localStorage.getItem(activeStorageKey())
  const trimmed = raw?.trim()
  return trimmed ? trimmed : null
}

export function saveAuthToken(token: string): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  const trimmed = token.trim()
  if (trimmed) {
    window.localStorage.setItem(activeStorageKey(), trimmed)
  } else {
    window.localStorage.removeItem(activeStorageKey())
  }
}

export function clearAuthToken(): void {
  if (typeof window === 'undefined' || !window.localStorage) return
  window.localStorage.removeItem(activeStorageKey())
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
