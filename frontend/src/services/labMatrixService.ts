import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  LabGrade,
  LabGradeDraft,
  LabGradeSaveResult,
  LabGradeStatus,
  LabMatrix,
  LabMatrixRow,
  LabMilestone,
  LabMilestoneDraft,
  LabMilestonesUpdate,
  LabPenaltySource,
  StudentLabMilestone,
  StudentLabProgress,
} from '../types/labMatrix'

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

const GRADE_STATUSES: readonly LabGradeStatus[] = ['not_submitted', 'in_progress', 'completed', 'excused']
const PENALTY_SOURCES: readonly LabPenaltySource[] = ['auto', 'manual', 'waived']

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asText(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

export function parseLabMilestone(raw: unknown): LabMilestone | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.title !== 'string') return null
  return {
    id: raw.id,
    subject: asText(raw.subject),
    group_scope: asText(raw.group_scope),
    order_index: asNumber(raw.order_index),
    title: raw.title,
    max_points: asNumber(raw.max_points),
    due_week: asNullableNumber(raw.due_week),
    penalty_per_week: asNumber(raw.penalty_per_week),
    max_penalty: asNullableNumber(raw.max_penalty),
  }
}

export function parseLabGrade(raw: unknown): LabGrade | null {
  if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.milestone_id !== 'string') return null
  const status = GRADE_STATUSES.includes(raw.status as LabGradeStatus)
    ? (raw.status as LabGradeStatus)
    : 'not_submitted'
  const source = PENALTY_SOURCES.includes(raw.penalty_source as LabPenaltySource)
    ? (raw.penalty_source as LabPenaltySource)
    : 'auto'
  return {
    id: raw.id,
    milestone_id: raw.milestone_id,
    student_id: asText(raw.student_id),
    status,
    raw_score: asNullableNumber(raw.raw_score),
    submitted_week: asNullableNumber(raw.submitted_week),
    due_week: asNullableNumber(raw.due_week),
    weeks_late: asNumber(raw.weeks_late),
    penalty_applied: asNumber(raw.penalty_applied),
    penalty_waived: raw.penalty_waived === true,
    penalty_source: source,
    manual_penalty: asNullableNumber(raw.manual_penalty),
    final_score: asNullableNumber(raw.final_score),
    feedback: typeof raw.feedback === 'string' && raw.feedback.trim() ? raw.feedback : null,
    graded_by_teacher_id: typeof raw.graded_by_teacher_id === 'string' ? raw.graded_by_teacher_id : null,
    updated_at: asText(raw.updated_at),
  }
}

function parseRow(raw: unknown): LabMatrixRow | null {
  if (!isRecord(raw) || typeof raw.student_id !== 'string') return null
  const grades: Record<string, LabGrade> = {}
  if (isRecord(raw.grades_by_milestone)) {
    for (const [milestoneId, value] of Object.entries(raw.grades_by_milestone)) {
      const grade = parseLabGrade(value)
      if (grade) grades[milestoneId] = grade
    }
  }
  return {
    student_id: raw.student_id,
    student_name: asText(raw.student_name),
    group: asText(raw.group),
    total_score: asNumber(raw.total_score),
    max_possible_score: asNumber(raw.max_possible_score),
    grades_by_milestone: grades,
  }
}

export function parseLabMatrix(raw: unknown): LabMatrix | null {
  if (!isRecord(raw) || !Array.isArray(raw.milestones) || !Array.isArray(raw.rows)) return null
  return {
    subject: asText(raw.subject),
    group_scope: asText(raw.group_scope),
    current_teaching_week: asNullableNumber(raw.current_teaching_week),
    milestones: raw.milestones
      .map(parseLabMilestone)
      .filter((item): item is LabMilestone => item !== null),
    rows: raw.rows.map(parseRow).filter((item): item is LabMatrixRow => item !== null),
  }
}

function parseStudentMilestone(raw: unknown): StudentLabMilestone | null {
  if (!isRecord(raw)) return null
  const milestone = parseLabMilestone(raw.milestone)
  if (!milestone) return null
  return { milestone, grade: parseLabGrade(raw.grade) }
}

export function parseStudentLabProgress(raw: unknown): StudentLabProgress | null {
  if (!isRecord(raw) || typeof raw.subject !== 'string') return null
  return {
    subject: raw.subject,
    completed_count: asNumber(raw.completed_count),
    milestone_count: asNumber(raw.milestone_count),
    total_score: asNumber(raw.total_score),
    max_possible_score: asNumber(raw.max_possible_score),
    milestones: Array.isArray(raw.milestones)
      ? raw.milestones.map(parseStudentMilestone).filter((item): item is StudentLabMilestone => item !== null)
      : [],
  }
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, fallback))
  }
  return response.json()
}

/** The matrix for one subject and group. The first fetch creates Lab 1..7 when none exist. */
export async function getLabMatrix(subject: string, group: string, options: RequestOptions = {}): Promise<LabMatrix> {
  const query = new URLSearchParams({ subject, group })
  const response = await fetch(buildApiUrl(`/api/teacher/lab-matrix?${query.toString()}`), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  const parsed = parseLabMatrix(await readJson(response, 'Could not load the lab matrix'))
  if (!parsed) throw new Error('Malformed lab matrix response from server.')
  return parsed
}

export async function saveLabMilestones(
  subject: string,
  groupScope: string,
  milestones: readonly LabMilestoneDraft[],
  options: RequestOptions = {},
): Promise<LabMilestonesUpdate> {
  const response = await fetch(buildApiUrl('/api/teacher/lab-matrix/milestones'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders(options.token) },
    body: JSON.stringify({
      subject,
      group_scope: groupScope,
      milestones: milestones.map((item) => ({
        ...(item.id ? { id: item.id } : {}),
        title: item.title,
        max_points: item.max_points,
        due_week: item.due_week,
        penalty_per_week: item.penalty_per_week,
        max_penalty: item.max_penalty,
      })),
    }),
  })
  const body = await readJson(response, 'Could not save the milestones')
  if (!isRecord(body) || !Array.isArray(body.milestones)) {
    throw new Error('Malformed milestones response from server.')
  }
  return {
    milestones: body.milestones
      .map(parseLabMilestone)
      .filter((item): item is LabMilestone => item !== null),
    recalculated: asNumber(body.recalculated),
    skipped_manual: asNumber(body.skipped_manual),
    skipped_waived: asNumber(body.skipped_waived),
  }
}

export async function saveLabGrade(draft: LabGradeDraft, options: RequestOptions = {}): Promise<LabGradeSaveResult> {
  const feedback = draft.feedback.trim()
  const response = await fetch(buildApiUrl('/api/teacher/lab-matrix/grade'), {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json', ...getAuthHeaders(options.token) },
    body: JSON.stringify({
      milestone_id: draft.milestone_id,
      student_id: draft.student_id,
      status: draft.status,
      raw_score: draft.raw_score,
      submitted_week: draft.submitted_week,
      penalty_waived: draft.penalty_waived,
      manual_penalty: draft.manual_penalty,
      ...(feedback ? { feedback } : {}),
    }),
  })
  const body = await readJson(response, 'Could not save the grade')
  const grade = isRecord(body) ? parseLabGrade(body.grade) : null
  if (!grade || !isRecord(body)) throw new Error('Malformed grade response from server.')
  return { grade, total_score: asNumber(body.total_score) }
}

/** The student's milestones and grades, grouped by subject. */
export async function getStudentLabProgress(options: RequestOptions = {}): Promise<StudentLabProgress[]> {
  const response = await fetch(buildApiUrl('/api/student/lab-progress'), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  const rawList = await readJson(response, 'Could not load lab progress')
  if (!Array.isArray(rawList)) throw new Error('Malformed lab progress response: expected an array')
  return rawList
    .map(parseStudentLabProgress)
    .filter((item): item is StudentLabProgress => item !== null)
}
