import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  OfficeHourBooking,
  OfficeHourEvent,
  OfficeHourRule,
  OfficeHourRuleDraft,
  OfficeHourSlot,
  OfficeHourTeacher,
} from '../types/officeHours'
import { buildBookingBody, buildRuleBody } from '../utils/officeHours'

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

function requestInit(method: string, token: string | undefined, body?: unknown, signal?: AbortSignal): RequestInit {
  const headers: Record<string, string> = { ...getAuthHeaders(token) }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  return {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  }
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

function asLocationType(value: unknown): 'in_person' | 'online' {
  return value === 'online' ? 'online' : 'in_person'
}

export function parseOfficeHourRule(raw: unknown): OfficeHourRule | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    teacherId: asText(raw.teacher_id),
    dayOfWeek: asNumber(raw.day_of_week),
    startTimeLocal: asText(raw.start_time_local),
    endTimeLocal: asText(raw.end_time_local),
    locationType: asLocationType(raw.location_type),
    room: asNullableText(raw.room),
    buildingName: asNullableText(raw.building_name),
    meetingUrl: asNullableText(raw.meeting_url),
    notes: asNullableText(raw.notes),
    isActive: raw.is_active !== false,
  }
}

export function parseOfficeHourTeacher(raw: unknown): OfficeHourTeacher | null {
  if (!isRecord(raw) || typeof raw.teacher_id !== 'string') return null
  const rules = Array.isArray(raw.rules)
    ? raw.rules.map(parseOfficeHourRule).filter((rule): rule is OfficeHourRule => rule !== null)
    : []
  return { teacherId: raw.teacher_id, teacherName: asText(raw.teacher_name), rules }
}

export function parseOfficeHourSlot(raw: unknown): OfficeHourSlot | null {
  if (!isRecord(raw) || typeof raw.rule_id !== 'string') return null
  return {
    ruleId: raw.rule_id,
    slotStart: asText(raw.slot_start),
    slotEnd: asText(raw.slot_end),
    locationType: asLocationType(raw.location_type),
    locationDetail: asText(raw.location_detail),
    isBooked: raw.is_booked === true,
    bookedByMe: raw.booked_by_me === true,
  }
}

export function parseOfficeHourBooking(raw: unknown): OfficeHourBooking | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  const cancelledBy = raw.cancelled_by === 'teacher' || raw.cancelled_by === 'student' ? raw.cancelled_by : null
  return {
    id: raw.id,
    ruleId: asNullableText(raw.rule_id),
    teacherId: asText(raw.teacher_id),
    teacherName: asText(raw.teacher_name),
    studentId: asText(raw.student_id),
    studentName: asText(raw.student_name),
    slotStart: asText(raw.slot_start),
    slotEnd: asText(raw.slot_end),
    locationType: asLocationType(raw.location_type),
    locationDetail: asText(raw.location_detail),
    agendaNote: asText(raw.agenda_note),
    status: raw.status === 'cancelled' ? 'cancelled' : 'confirmed',
    cancelledBy,
    cancellationReason: asNullableText(raw.cancellation_reason),
    createdAt: asText(raw.created_at),
  }
}

/** The realtime payload for `office_hours.updated`. Returns null when the shape is wrong. */
export function parseOfficeHourEvent(raw: unknown): OfficeHourEvent | null {
  if (!isRecord(raw) || typeof raw.booking_id !== 'string') return null
  const cancelledBy = raw.cancelled_by === 'teacher' || raw.cancelled_by === 'student' ? raw.cancelled_by : null
  return {
    bookingId: raw.booking_id,
    status: raw.status === 'cancelled' ? 'cancelled' : 'confirmed',
    cancelledBy,
    slotStart: asText(raw.slot_start),
  }
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  if (!response.ok) throw new Error(await readErrorDetail(response, fallback))
  return response.json()
}

function parseList<T>(raw: unknown, parse: (item: unknown) => T | null, message: string): T[] {
  if (!Array.isArray(raw)) throw new Error(message)
  return raw.map(parse).filter((item): item is T => item !== null)
}

/** Public to any signed-in user: the directory of teachers with open blocks. */
export async function listOfficeHourTeachers(options: RequestOptions = {}): Promise<OfficeHourTeacher[]> {
  const response = await fetch(buildApiUrl('/api/office-hours/teachers'), requestInit('GET', options.token, undefined, options.signal))
  return parseList(await readJson(response, 'Could not load office hours'), parseOfficeHourTeacher, 'Malformed office hours response')
}

export async function listTeacherSlots(teacherId: string, days = 14, options: RequestOptions = {}): Promise<OfficeHourSlot[]> {
  const response = await fetch(
    buildApiUrl(`/api/office-hours/teachers/${encodeURIComponent(teacherId)}/slots?days=${days}`),
    requestInit('GET', options.token, undefined, options.signal),
  )
  return parseList(await readJson(response, 'Could not load open slots'), parseOfficeHourSlot, 'Malformed slots response')
}

export async function createOfficeHourBooking(
  slot: OfficeHourSlot,
  agendaNote: string,
  options: RequestOptions = {},
): Promise<OfficeHourBooking> {
  const response = await fetch(
    buildApiUrl('/api/office-hours/bookings'),
    requestInit('POST', options.token, buildBookingBody(slot, agendaNote), options.signal),
  )
  const booking = parseOfficeHourBooking(await readJson(response, 'Could not book this slot'))
  if (!booking) throw new Error('Malformed booking response from server.')
  return booking
}

export async function listMyOfficeHourBookings(options: RequestOptions = {}): Promise<OfficeHourBooking[]> {
  const response = await fetch(
    buildApiUrl('/api/office-hours/my-bookings'),
    requestInit('GET', options.token, undefined, options.signal),
  )
  return parseList(await readJson(response, 'Could not load your consultations'), parseOfficeHourBooking, 'Malformed bookings response')
}

export async function cancelOfficeHourBooking(bookingId: string, reason: string, options: RequestOptions = {}): Promise<OfficeHourBooking> {
  const trimmed = reason.trim()
  const response = await fetch(
    buildApiUrl(`/api/office-hours/bookings/${encodeURIComponent(bookingId)}/cancel`),
    requestInit('POST', options.token, { reason: trimmed === '' ? null : trimmed }, options.signal),
  )
  const booking = parseOfficeHourBooking(await readJson(response, 'Could not cancel this consultation'))
  if (!booking) throw new Error('Malformed cancellation response from server.')
  return booking
}

/** A short-lived link to the .ics invite. Open it in a new tab; it needs no Bearer header. */
export async function requestInviteLink(bookingId: string, options: RequestOptions = {}): Promise<string> {
  const response = await fetch(
    buildApiUrl(`/api/office-hours/bookings/${encodeURIComponent(bookingId)}/invite-token`),
    requestInit('POST', options.token, undefined, options.signal),
  )
  const raw = await readJson(response, 'Could not prepare the invite')
  if (!isRecord(raw) || typeof raw.url !== 'string') throw new Error('Malformed invite response from server.')
  return raw.url
}

export async function listTeacherOfficeHourRules(options: RequestOptions = {}): Promise<OfficeHourRule[]> {
  const response = await fetch(
    buildApiUrl('/api/teacher/office-hours/rules'),
    requestInit('GET', options.token, undefined, options.signal),
  )
  return parseList(await readJson(response, 'Could not load your office hours'), parseOfficeHourRule, 'Malformed rules response')
}

export async function createOfficeHourRule(draft: OfficeHourRuleDraft, options: RequestOptions = {}): Promise<OfficeHourRule> {
  const response = await fetch(
    buildApiUrl('/api/teacher/office-hours/rules'),
    requestInit('POST', options.token, buildRuleBody(draft), options.signal),
  )
  const rule = parseOfficeHourRule(await readJson(response, 'Could not publish these office hours'))
  if (!rule) throw new Error('Malformed rule response from server.')
  return rule
}

export async function pauseOfficeHourRule(ruleId: string, options: RequestOptions = {}): Promise<void> {
  const response = await fetch(
    buildApiUrl(`/api/teacher/office-hours/rules/${encodeURIComponent(ruleId)}`),
    requestInit('DELETE', options.token, undefined, options.signal),
  )
  await readJson(response, 'Could not pause this block')
}
