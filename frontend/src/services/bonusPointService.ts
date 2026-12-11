import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  AwardBonusInput,
  BonusAwardedEvent,
  BonusLogFilter,
  BonusPointEntry,
  BonusPointResult,
  BonusPointSummaryRow,
  BonusSummaryFilter,
  SubjectActivity,
} from '../types/bonusPoints'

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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function parseBreakdown(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {}
  const breakdown: Record<string, number> = {}
  for (const [key, amount] of Object.entries(value)) {
    if (typeof amount === 'number' && Number.isFinite(amount)) breakdown[key] = amount
  }
  return breakdown
}

export function parseBonusEntry(raw: unknown): BonusPointEntry | null {
  if (!isRecord(raw)) return null
  if (
    typeof raw.id !== 'string' ||
    typeof raw.student_id !== 'string' ||
    typeof raw.class_session_id !== 'string' ||
    typeof raw.subject !== 'string' ||
    typeof raw.points !== 'number'
  ) {
    return null
  }
  return {
    id: raw.id,
    student_id: raw.student_id,
    student_name: asText(raw.student_name),
    teacher_id: asText(raw.teacher_id),
    teacher_name: asText(raw.teacher_name),
    class_session_id: raw.class_session_id,
    session_date: asText(raw.session_date),
    subject: raw.subject,
    class_type: asText(raw.class_type) || 'Other',
    points: raw.points,
    reason: typeof raw.reason === 'string' && raw.reason.trim() ? raw.reason : null,
    is_voided: raw.is_voided === true,
    created_at: asText(raw.created_at),
  }
}

export function parseBonusResult(raw: unknown): BonusPointResult | null {
  if (!isRecord(raw)) return null
  const entry = parseBonusEntry(raw.entry)
  if (!entry) return null
  return {
    entry,
    session_bonus_points: asNumber(raw.session_bonus_points),
    subject_activity_total: asNumber(raw.subject_activity_total),
  }
}

export function parseSubjectActivity(raw: unknown): SubjectActivity | null {
  if (!isRecord(raw) || typeof raw.subject !== 'string') return null
  const entries = Array.isArray(raw.entries)
    ? raw.entries.map(parseBonusEntry).filter((item): item is BonusPointEntry => item !== null)
    : []
  return {
    subject: raw.subject,
    bonus_total: asNumber(raw.bonus_total),
    breakdown_by_type: parseBreakdown(raw.breakdown_by_type),
    quiz_total: asNumber(raw.quiz_total),
    lab_total: asNumber(raw.lab_total),
    continuous_total: asNumber(raw.continuous_total),
    entries,
  }
}

export function parseSummaryRow(raw: unknown): BonusPointSummaryRow | null {
  if (!isRecord(raw) || typeof raw.student_id !== 'string' || typeof raw.subject !== 'string') return null
  return {
    student_id: raw.student_id,
    student_name: asText(raw.student_name),
    group: asText(raw.group),
    subject: raw.subject,
    total_points: asNumber(raw.total_points),
    breakdown_by_type: parseBreakdown(raw.breakdown_by_type),
  }
}

/** Reads the `bonus.awarded` payload. Returns null when the subject or points are missing. */
export function parseBonusAwardedEvent(payload: Record<string, unknown>): BonusAwardedEvent | null {
  if (typeof payload.subject !== 'string' || typeof payload.points !== 'number') return null
  return { subject: payload.subject, points: payload.points }
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, fallback))
  }
  return response.json()
}

function withQuery(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) {
    if (value && value.trim()) query.set(key, value.trim())
  }
  const search = query.toString()
  return search ? `${path}?${search}` : path
}

/** Awards points (or removes them, with a note) for one student in one class. */
export async function awardBonusPoints(input: AwardBonusInput, options: RequestOptions = {}): Promise<BonusPointResult> {
  const response = await fetch(buildApiUrl('/api/teacher/bonus-points'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders(options.token) },
    body: JSON.stringify({
      class_id: input.class_id,
      student_id: input.student_id,
      points: input.points,
      ...(input.reason ? { reason: input.reason } : {}),
    }),
  })
  const parsed = parseBonusResult(await readJson(response, 'Could not save the points'))
  if (!parsed) throw new Error('Malformed bonus points response from server.')
  return parsed
}

/** Voids an entry. It stays in the audit ledger but stops counting toward totals. */
export async function voidBonusPoint(entryId: string, options: RequestOptions = {}): Promise<BonusPointResult> {
  const response = await fetch(buildApiUrl(`/api/teacher/bonus-points/${encodeURIComponent(entryId)}/void`), {
    method: 'POST',
    headers: getAuthHeaders(options.token),
  })
  const parsed = parseBonusResult(await readJson(response, 'Could not void the entry'))
  if (!parsed) throw new Error('Malformed bonus points response from server.')
  return parsed
}

export async function getBonusPointLog(filter: BonusLogFilter, options: RequestOptions = {}): Promise<BonusPointEntry[]> {
  const path = withQuery('/api/teacher/bonus-points', {
    class_id: filter.class_id,
    student_id: filter.student_id,
    subject: filter.subject,
    class_type: filter.class_type,
  })
  const response = await fetch(buildApiUrl(path), { headers: getAuthHeaders(options.token), signal: options.signal })
  const rawList = await readJson(response, 'Could not load the activity log')
  if (!Array.isArray(rawList)) throw new Error('Malformed activity log response: expected an array')
  return rawList.map(parseBonusEntry).filter((item): item is BonusPointEntry => item !== null)
}

export async function getBonusPointSummary(
  filter: BonusSummaryFilter,
  options: RequestOptions = {},
): Promise<BonusPointSummaryRow[]> {
  const path = withQuery('/api/teacher/bonus-points/summary', {
    subject: filter.subject,
    group: filter.group,
    class_type: filter.class_type,
  })
  const response = await fetch(buildApiUrl(path), { headers: getAuthHeaders(options.token), signal: options.signal })
  const rawList = await readJson(response, 'Could not load the activity totals')
  if (!Array.isArray(rawList)) throw new Error('Malformed activity totals response: expected an array')
  return rawList.map(parseSummaryRow).filter((item): item is BonusPointSummaryRow => item !== null)
}

/** The student's activity totals for every enrolled subject, with their own ledger. */
export async function getStudentActivityScores(options: RequestOptions = {}): Promise<SubjectActivity[]> {
  const response = await fetch(buildApiUrl('/api/student/activity-scores'), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  const rawList = await readJson(response, 'Could not load activity scores')
  if (!Array.isArray(rawList)) throw new Error('Malformed activity scores response: expected an array')
  return rawList.map(parseSubjectActivity).filter((item): item is SubjectActivity => item !== null)
}
