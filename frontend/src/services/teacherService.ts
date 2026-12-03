import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { AttendanceStatus, RosterStudent } from '../types/roster'
import type { TeacherClass } from '../types/teacher'
import type { TeacherTeamsPayload, TeamsChannelSummary } from '../types/teams'
import { parseTeamsSummary } from '../utils/teamsChannel'

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = {
    Accept: 'application/json',
  }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`
  }
  return headers
}

export async function getTeacherClasses(token?: string): Promise<TeacherClass[]> {
  const response = await fetch(buildApiUrl('/api/teacher/classes'), {
    headers: getAuthHeaders(token),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load classes'))
  }
  const rawList = (await response.json()) as unknown[]
  if (!Array.isArray(rawList)) {
    throw new Error('Malformed classes response: expected an array')
  }
  return rawList.map((item: any) => ({
    class_id: item.class_id ?? item.id,
    id: item.id ?? item.class_id,
    subject: item.subject,
    group: item.group ?? item.required_group ?? '',
    required_group: item.required_group ?? item.group,
    time: item.time,
    building_name: item.building_name,
    room: item.room,
    class_type: item.class_type,
    is_optional: item.is_optional,
    // Effective times include broadcast delays; the timetable values are the fallback.
    start_time: item.effective_start_time ?? item.start_time,
    end_time: item.effective_end_time ?? item.end_time,
    teams: parseTeamsSummary(item.teams),
    scheduled_room: item.scheduled_room ?? null,
    delay_minutes: typeof item.delay_minutes === 'number' ? item.delay_minutes : 0,
    is_cancelled: item.is_cancelled === true,
  }))
}

/** Teams channels this teacher configured, optionally limited to one subject. */
export async function getTeacherTeams(subject?: string, token?: string): Promise<TeamsChannelSummary[]> {
  const trimmed = subject?.trim() ?? ''
  const path = trimmed
    ? `/api/teacher/teams?${new URLSearchParams({ subject: trimmed }).toString()}`
    : '/api/teacher/teams'
  const response = await fetch(buildApiUrl(path), {
    headers: getAuthHeaders(token),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load Teams channels'))
  }
  const rawList = (await response.json()) as unknown
  if (!Array.isArray(rawList)) {
    throw new Error('Malformed Teams channels response: expected an array')
  }
  return rawList
    .map((item) => parseTeamsSummary(item))
    .filter((item): item is TeamsChannelSummary => item !== null)
}

/** Creates or updates the Teams channel for one scope (course, class type, or group). */
export async function upsertTeacherTeams(
  payload: TeacherTeamsPayload,
  token?: string,
): Promise<TeamsChannelSummary> {
  const response = await fetch(buildApiUrl('/api/teacher/teams'), {
    method: 'PUT',
    headers: {
      'Content-Type': 'application/json',
      ...getAuthHeaders(token),
    },
    body: JSON.stringify(payload),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not save Teams channel'))
  }
  const saved = parseTeamsSummary(await response.json())
  if (!saved) {
    throw new Error('Malformed Teams channel response from server.')
  }
  return saved
}

export async function deleteTeacherTeams(channelId: string, token?: string): Promise<void> {
  const response = await fetch(buildApiUrl(`/api/teacher/teams/${encodeURIComponent(channelId)}`), {
    method: 'DELETE',
    headers: getAuthHeaders(token),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not remove Teams channel'))
  }
}

export async function getRoster(classId: string, token?: string): Promise<RosterStudent[]> {
  const response = await fetch(buildApiUrl(`/api/teacher/roster/${encodeURIComponent(classId)}`), {
    headers: getAuthHeaders(token),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load roster'))
  }
  const rawList = (await response.json()) as unknown[]
  if (!Array.isArray(rawList)) {
    throw new Error('Malformed roster response: expected an array')
  }
  return rawList.map((item: any) => ({
    id: item.id ?? item.student_id ?? item.user_id,
    student_id: item.student_id ?? item.id,
    user_id: item.user_id ?? item.id,
    name: item.name,
    group: item.group,
    status: item.status,
    override: Boolean(item.override),
    last_seen_seconds_ago: item.last_seen_seconds_ago ?? null,
    session_bonus_points: typeof item.session_bonus_points === 'number' ? item.session_bonus_points : 0,
    subject_activity_total: typeof item.subject_activity_total === 'number' ? item.subject_activity_total : 0,
    is_visitor: item.is_visitor === true,
  }))
}

export async function overrideAttendance(
  classId: string,
  studentId: string,
  status: AttendanceStatus = 'Present',
  token?: string,
): Promise<void> {
  const headers = {
    'Content-Type': 'application/json',
    ...getAuthHeaders(token),
  }
  const response = await fetch(buildApiUrl('/api/teacher/override'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      class_id: classId,
      student_id: studentId,
      user_id: studentId,
      status,
    }),
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not override attendance'))
  }
}
