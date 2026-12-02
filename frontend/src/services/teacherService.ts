import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { AttendanceStatus, RosterStudent } from '../types/roster'
import type { TeacherClass } from '../types/teacher'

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
    start_time: item.start_time,
    end_time: item.end_time,
  }))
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
