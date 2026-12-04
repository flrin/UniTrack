import { openExternal } from '../platform/external'
import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  LabQueueSnapshot,
  QueueCalledEvent,
  QueueGradeDraft,
  QueueJoinDraft,
  QueueTicket,
  QueueTicketStatus,
  VisitingCheckinResult,
  VisitingLab,
} from '../types/labQueue'
import { buildGradeBody, buildJoinBody } from '../utils/labQueue'

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

const TICKET_STATUSES: readonly QueueTicketStatus[] = ['waiting', 'grading', 'done', 'cancelled']

/** A visiting check-in refused for distance. The page shows how far away the student is. */
export class VisitingCheckinRejected extends Error {
  readonly distanceMeters: number
  readonly radiusMeters: number

  constructor(message: string, distanceMeters: number, radiusMeters: number) {
    super(message)
    this.name = 'VisitingCheckinRejected'
    this.distanceMeters = distanceMeters
    this.radiusMeters = radiusMeters
  }
}

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asBoolean(value: unknown): boolean {
  return value === true
}

export function parseVisitingLab(raw: unknown): VisitingLab | null {
  if (!isRecord(raw) || typeof raw.class_id !== 'string') return null
  return {
    classId: raw.class_id,
    subject: asText(raw.subject),
    group: asText(raw.group),
    time: asText(raw.time),
    room: asNullableText(raw.room),
    buildingName: asText(raw.building_name),
    targetLat: asNumber(raw.target_lat),
    targetLng: asNumber(raw.target_lng),
    alreadyCheckedIn: asBoolean(raw.already_checked_in),
  }
}

export function parseQueueTicket(raw: unknown): QueueTicket | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  const status = TICKET_STATUSES.includes(raw.status as QueueTicketStatus)
    ? (raw.status as QueueTicketStatus)
    : 'waiting'
  return {
    id: raw.id,
    classSessionId: asText(raw.class_session_id),
    status,
    isMine: asBoolean(raw.is_mine),
    isMakeupVisit: asBoolean(raw.is_makeup_visit),
    studentId: asNullableText(raw.student_id),
    studentName: asNullableText(raw.student_name),
    studentGroup: asNullableText(raw.student_group),
    note: asNullableText(raw.note),
    milestoneId: asNullableText(raw.milestone_id),
    milestoneTitle: asNullableText(raw.milestone_title),
    attachmentFileId: asNullableText(raw.attachment_file_id),
    attachmentDownloadUrl: asNullableText(raw.attachment_download_url),
    queuePosition: asNullableNumber(raw.queue_position),
    estimatedWaitMinutes: asNullableNumber(raw.estimated_wait_minutes),
    deferredCount: asNumber(raw.deferred_count),
    joinedAt: asText(raw.joined_at),
    calledAt: asNullableText(raw.called_at),
    completedAt: asNullableText(raw.completed_at),
  }
}

export function parseLabQueueSnapshot(raw: unknown): LabQueueSnapshot | null {
  if (!isRecord(raw) || typeof raw.class_id !== 'string') return null
  const list = (value: unknown): QueueTicket[] =>
    Array.isArray(value)
      ? value.map(parseQueueTicket).filter((item): item is QueueTicket => item !== null)
      : []
  return {
    classId: raw.class_id,
    currentGrading: parseQueueTicket(raw.current_grading),
    waiting: list(raw.waiting),
    recentDone: list(raw.recent_done),
    avgMinutesPerStudent: asNumber(raw.avg_minutes_per_student),
    myTicket: parseQueueTicket(raw.my_ticket),
  }
}

export function parseQueueCalledEvent(payload: unknown): QueueCalledEvent | null {
  if (!isRecord(payload) || typeof payload.ticket_id !== 'string') return null
  return {
    ticketId: payload.ticket_id,
    classSessionId: asText(payload.class_session_id),
    subject: asText(payload.subject),
  }
}

/** The deferred ticket id, when a `queue.updated` event tells one student they were sent to the back. */
export function parseDeferredTicketId(payload: unknown): string | null {
  if (!isRecord(payload)) return null
  return typeof payload.deferred_ticket_id === 'string' ? payload.deferred_ticket_id : null
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  if (!response.ok) throw new Error(await readErrorDetail(response, fallback))
  return response.json()
}

function postJson(path: string, body: unknown, token?: string, signal?: AbortSignal): Promise<Response> {
  return fetch(buildApiUrl(path), {
    method: 'POST',
    headers: { ...getAuthHeaders(token), 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  })
}

export async function getVisitingLabs(options: RequestOptions = {}): Promise<VisitingLab[]> {
  const response = await fetch(buildApiUrl('/api/student/visiting-labs'), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  const rawList = await readJson(response, 'Could not load visiting labs')
  if (!Array.isArray(rawList)) throw new Error('Malformed visiting labs response: expected an array')
  return rawList.map(parseVisitingLab).filter((item): item is VisitingLab => item !== null)
}

export async function visitingCheckin(
  classId: string,
  point: { lat: number; lng: number },
  options: RequestOptions = {},
): Promise<VisitingCheckinResult> {
  const response = await postJson(
    '/api/student/visiting-checkin',
    { class_id: classId, user_lat: point.lat, user_lng: point.lng },
    options.token,
    options.signal,
  )
  if (response.status === 403) {
    const body: unknown = await response.json().catch(() => null)
    if (isRecord(body) && typeof body.distance_meters === 'number' && typeof body.radius_meters === 'number') {
      throw new VisitingCheckinRejected(
        asText(body.detail) || 'You must be inside the visiting lab room to check in',
        body.distance_meters,
        body.radius_meters,
      )
    }
  }
  const raw = await readJson(response, 'Could not check in to the visiting lab')
  if (!isRecord(raw)) throw new Error('Malformed check-in response from server.')
  return { status: asText(raw.status), distanceMeters: asNumber(raw.distance_meters) }
}

export async function getLabQueue(classId: string, options: RequestOptions = {}): Promise<LabQueueSnapshot> {
  const response = await fetch(buildApiUrl(`/api/queue/${encodeURIComponent(classId)}`), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  const snapshot = parseLabQueueSnapshot(await readJson(response, 'Could not load the lab queue'))
  if (!snapshot) throw new Error('Malformed lab queue response from server.')
  return snapshot
}

export async function joinLabQueue(
  classId: string,
  draft: QueueJoinDraft,
  options: RequestOptions = {},
): Promise<LabQueueSnapshot> {
  const response = await postJson(
    `/api/queue/${encodeURIComponent(classId)}/join`,
    buildJoinBody(draft),
    options.token,
    options.signal,
  )
  const snapshot = parseLabQueueSnapshot(await readJson(response, 'Could not join the lab queue'))
  if (!snapshot) throw new Error('Malformed lab queue response from server.')
  return snapshot
}

export async function leaveLabQueue(ticketId: string, options: RequestOptions = {}): Promise<void> {
  const response = await fetch(buildApiUrl(`/api/queue/tickets/${encodeURIComponent(ticketId)}`), {
    method: 'DELETE',
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  await readJson(response, 'Could not leave the queue')
}

function gradeBody(grade: QueueGradeDraft | null): Record<string, unknown> | undefined {
  return grade ? buildGradeBody(grade) : undefined
}

async function teacherSnapshot(response: Response, fallback: string): Promise<LabQueueSnapshot> {
  const snapshot = parseLabQueueSnapshot(await readJson(response, fallback))
  if (!snapshot) throw new Error('Malformed lab queue response from server.')
  return snapshot
}

export async function callNextStudent(
  classId: string,
  grade: QueueGradeDraft | null,
  options: RequestOptions = {},
): Promise<LabQueueSnapshot> {
  const response = await postJson(
    `/api/teacher/queue/${encodeURIComponent(classId)}/next`,
    gradeBody(grade),
    options.token,
    options.signal,
  )
  return teacherSnapshot(response, 'Could not call the next student')
}

export async function deferQueueTicket(ticketId: string, options: RequestOptions = {}): Promise<LabQueueSnapshot> {
  const response = await postJson(
    `/api/teacher/queue/tickets/${encodeURIComponent(ticketId)}/defer`,
    undefined,
    options.token,
    options.signal,
  )
  return teacherSnapshot(response, 'Could not send the student to the back of the queue')
}

export async function completeQueueTicket(
  ticketId: string,
  grade: QueueGradeDraft | null,
  options: RequestOptions = {},
): Promise<LabQueueSnapshot> {
  const response = await postJson(
    `/api/teacher/queue/tickets/${encodeURIComponent(ticketId)}/complete`,
    gradeBody(grade),
    options.token,
    options.signal,
  )
  return teacherSnapshot(response, 'Could not finish this ticket')
}

/** Opens a queue attachment in a new tab, using a short-lived download grant so no token stays in the page. */
export async function openQueueAttachment(fileId: string, options: RequestOptions = {}): Promise<void> {
  const raw = await readJson(
    await postJson(`/api/files/${encodeURIComponent(fileId)}/download-token`, undefined, options.token),
    'Could not open the file',
  )
  const url = isRecord(raw) ? raw.url : undefined
  if (typeof url !== 'string') throw new Error('Malformed download response from server.')
  await openExternal(buildApiUrl(url))
}
