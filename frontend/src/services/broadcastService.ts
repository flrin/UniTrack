import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  BroadcastCategory,
  BroadcastCreatePayload,
  BroadcastDeleteResult,
  BroadcastItem,
} from '../types/broadcast'
import { parseTeamsSummary } from '../utils/teamsChannel'

const CATEGORIES: readonly BroadcastCategory[] = ['general', 'room_change', 'delayed_start', 'cancelled']

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`
  }
  return headers
}

function asNonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

/** Parses one broadcast. Returns null when a required field is missing or malformed. */
export function parseBroadcastItem(raw: unknown): BroadcastItem | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const category = record.category
  if (
    typeof record.id !== 'string' ||
    typeof record.class_session_id !== 'string' ||
    typeof record.message !== 'string' ||
    typeof record.created_at !== 'string' ||
    typeof record.apply_schedule_override !== 'boolean' ||
    typeof record.is_cancelled !== 'boolean' ||
    !CATEGORIES.includes(category as BroadcastCategory)
  ) {
    return null
  }
  return {
    id: record.id,
    class_session_id: record.class_session_id,
    subject: typeof record.subject === 'string' ? record.subject : '',
    category: category as BroadcastCategory,
    message: record.message,
    apply_schedule_override: record.apply_schedule_override,
    original_room: asNonEmptyString(record.original_room),
    new_room: asNonEmptyString(record.new_room),
    delay_minutes: typeof record.delay_minutes === 'number' ? record.delay_minutes : null,
    is_cancelled: record.is_cancelled,
    created_at: record.created_at,
    teams: parseTeamsSummary(record.teams),
  }
}

function parseList(raw: unknown, label: string): BroadcastItem[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Malformed ${label} response: expected an array`)
  }
  return raw
    .map((item) => parseBroadcastItem(item))
    .filter((item): item is BroadcastItem => item !== null)
}

/** Broadcasts from the last 7 days for every class in the student's schedule. */
export async function getStudentBroadcasts(options: RequestOptions = {}): Promise<BroadcastItem[]> {
  const response = await fetch(buildApiUrl('/api/student/broadcasts'), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load teacher announcements'))
  }
  return parseList((await response.json()) as unknown, 'broadcasts')
}

/** Active broadcasts for one class and its lecture siblings, newest first. */
export async function getTeacherBroadcasts(classId: string, options: RequestOptions = {}): Promise<BroadcastItem[]> {
  const response = await fetch(buildApiUrl(`/api/teacher/broadcasts/${encodeURIComponent(classId)}`), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load broadcasts'))
  }
  return parseList((await response.json()) as unknown, 'broadcasts')
}

export async function createTeacherBroadcast(
  payload: BroadcastCreatePayload,
  options: RequestOptions = {},
): Promise<BroadcastItem> {
  const response = await fetch(buildApiUrl('/api/teacher/broadcasts'), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(options.token),
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not send the broadcast'))
  }
  const saved = parseBroadcastItem((await response.json()) as unknown)
  if (!saved) {
    throw new Error('Malformed broadcast response from server.')
  }
  return saved
}

export async function deleteTeacherBroadcast(
  broadcastId: string,
  options: RequestOptions = {},
): Promise<BroadcastDeleteResult> {
  const response = await fetch(buildApiUrl(`/api/teacher/broadcasts/${encodeURIComponent(broadcastId)}`), {
    method: 'DELETE',
    headers: getAuthHeaders(options.token),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not remove the broadcast'))
  }
  const record = ((await response.json()) ?? {}) as Record<string, unknown>
  return {
    id: typeof record.id === 'string' ? record.id : broadcastId,
    reverted: record.reverted === true,
  }
}
