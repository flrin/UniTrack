import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { ExamBase, ExamDraft, ExamItem, SeatSplit, StudentExamItem, StudentExamsResponse } from '../types/exam'
import { buildExamBody, normalizeExamType } from '../utils/exams'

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

function parseSeatSplits(raw: unknown): SeatSplit[] {
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) =>
    isRecord(item) && typeof item.label === 'string' && typeof item.room === 'string'
      ? [{ label: item.label, room: item.room }]
      : [],
  )
}

function parseExamBase(raw: unknown): ExamBase | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    subject: asText(raw.subject),
    examType: normalizeExamType(raw.exam_type),
    targetScope: asText(raw.target_scope),
    startTime: asText(raw.start_time),
    endTime: asText(raw.end_time),
    primaryRoom: asText(raw.primary_room),
    buildingName: asNullableText(raw.building_name),
    seatSplits: parseSeatSplits(raw.seat_splits),
    seatSplitNote: asNullableText(raw.seat_split_note),
  }
}

export function parseExamItem(raw: unknown): ExamItem | null {
  const base = parseExamBase(raw)
  if (!base || !isRecord(raw)) return null
  return { ...base, createdAt: asText(raw.created_at) }
}

export function parseStudentExamItem(raw: unknown): StudentExamItem | null {
  const base = parseExamBase(raw)
  if (!base || !isRecord(raw)) return null
  return {
    ...base,
    resolvedRoomForMe: asNullableText(raw.resolved_room_for_me),
    isPinnedRetake: raw.is_pinned_retake === true,
    secondsUntilStart: asNumber(raw.seconds_until_start),
  }
}

function parseSubjects(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string') : []
}

function parsePinnedSubjects(raw: unknown): string[] {
  return isRecord(raw) ? parseSubjects(raw.pinned_retake_subjects) : []
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  if (!response.ok) throw new Error(await readErrorDetail(response, fallback))
  return response.json()
}

// Exams never touch the attendance heartbeat: this module must not import checkInService or geolocation.

export async function listTeacherExams(options: RequestOptions = {}): Promise<ExamItem[]> {
  const response = await fetch(buildApiUrl('/api/teacher/exams'), requestInit('GET', options.token, undefined, options.signal))
  const raw = await readJson(response, 'Could not load exams')
  if (!Array.isArray(raw)) throw new Error('Malformed exams response: expected an array')
  return raw.map(parseExamItem).filter((item): item is ExamItem => item !== null)
}

export async function createExam(draft: ExamDraft, options: RequestOptions = {}): Promise<ExamItem> {
  const response = await fetch(
    buildApiUrl('/api/teacher/exams'),
    requestInit('POST', options.token, buildExamBody(draft), options.signal),
  )
  const exam = parseExamItem(await readJson(response, 'Could not save the exam'))
  if (!exam) throw new Error('Malformed exam response from server.')
  return exam
}

export async function updateExam(examId: string, draft: ExamDraft, options: RequestOptions = {}): Promise<ExamItem> {
  const response = await fetch(
    buildApiUrl(`/api/teacher/exams/${encodeURIComponent(examId)}`),
    requestInit('PUT', options.token, buildExamBody(draft), options.signal),
  )
  const exam = parseExamItem(await readJson(response, 'Could not update the exam'))
  if (!exam) throw new Error('Malformed exam response from server.')
  return exam
}

export async function deleteExam(examId: string, options: RequestOptions = {}): Promise<void> {
  const response = await fetch(
    buildApiUrl(`/api/teacher/exams/${encodeURIComponent(examId)}`),
    requestInit('DELETE', options.token, undefined, options.signal),
  )
  await readJson(response, 'Could not delete the exam')
}

export async function getStudentExams(options: RequestOptions = {}): Promise<StudentExamsResponse> {
  const response = await fetch(
    buildApiUrl('/api/student/exams'),
    requestInit('GET', options.token, undefined, options.signal),
  )
  const raw = await readJson(response, 'Could not load your exams')
  if (!isRecord(raw) || !Array.isArray(raw.exams)) throw new Error('Malformed exams response from server.')
  return {
    exams: raw.exams.map(parseStudentExamItem).filter((item): item is StudentExamItem => item !== null),
    pinnedRetakeSubjects: parsePinnedSubjects(raw),
  }
}

export async function listExamSubjects(options: RequestOptions = {}): Promise<string[]> {
  const response = await fetch(
    buildApiUrl('/api/exams/subjects'),
    requestInit('GET', options.token, undefined, options.signal),
  )
  return parseSubjects(await readJson(response, 'Could not load subjects'))
}

export async function pinRetake(subject: string, options: RequestOptions = {}): Promise<string[]> {
  const response = await fetch(
    buildApiUrl('/api/student/retakes/pin'),
    requestInit('POST', options.token, { subject }, options.signal),
  )
  return parsePinnedSubjects(await readJson(response, 'Could not pin this retake'))
}

export async function unpinRetake(subject: string, options: RequestOptions = {}): Promise<string[]> {
  const response = await fetch(
    buildApiUrl(`/api/student/retakes/pin/${encodeURIComponent(subject)}`),
    requestInit('DELETE', options.token, undefined, options.signal),
  )
  return parsePinnedSubjects(await readJson(response, 'Could not unpin this retake'))
}
