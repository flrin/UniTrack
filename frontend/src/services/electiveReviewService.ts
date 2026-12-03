import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  ElectiveEligibility,
  ElectiveInsight,
  ElectiveReviewDraft,
  ElectiveVerifyResult,
  OwnElectiveReview,
  PublicElectiveReview,
} from '../types/electiveReview'
import { buildReviewBody } from '../utils/electiveReviews'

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

function asNullableText(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asNumber(value: unknown): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : 0
}

function asNullableNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function parsePublicReview(raw: unknown): PublicElectiveReview | null {
  if (!isRecord(raw)) return null
  return {
    verificationBadge: asText(raw.verification_badge),
    reviewerYearCode: asNullableText(raw.reviewer_year_code),
    workloadRating: asNumber(raw.workload_rating),
    projectHeaviness: asNumber(raw.project_heaviness),
    qualityRating: asNumber(raw.quality_rating),
    examFormat: asText(raw.exam_format),
    wouldRecommend: raw.would_recommend === true,
    comment: asNullableText(raw.comment),
    createdAt: asText(raw.created_at),
  }
}

export function parseElectiveInsight(raw: unknown): ElectiveInsight | null {
  if (!isRecord(raw) || typeof raw.subject !== 'string') return null
  const reviews = Array.isArray(raw.reviews)
    ? raw.reviews.map(parsePublicReview).filter((item): item is PublicElectiveReview => item !== null)
    : []
  return {
    subject: raw.subject,
    reviewCount: asNumber(raw.review_count),
    avgWorkload: asNullableNumber(raw.avg_workload),
    avgProjectHeaviness: asNullableNumber(raw.avg_project_heaviness),
    avgQuality: asNullableNumber(raw.avg_quality),
    recommendPercent: asNullableNumber(raw.recommend_percent),
    commonExamFormats: Array.isArray(raw.common_exam_formats)
      ? raw.common_exam_formats.filter((item): item is string => typeof item === 'string')
      : [],
    reviews,
  }
}

function parseOwnReview(raw: unknown): OwnElectiveReview | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    subject: asText(raw.subject),
    verificationBadge: asText(raw.verification_badge),
    reviewerYearCode: asNullableText(raw.reviewer_year_code),
    workloadRating: asNumber(raw.workload_rating),
    projectHeaviness: asNumber(raw.project_heaviness),
    qualityRating: asNumber(raw.quality_rating),
    examFormat: asText(raw.exam_format),
    wouldRecommend: raw.would_recommend === true,
    comment: asNullableText(raw.comment),
    createdAt: asText(raw.created_at),
    updatedAt: asText(raw.updated_at),
  }
}

export function parseElectiveEligibility(raw: unknown): ElectiveEligibility | null {
  if (!isRecord(raw) || typeof raw.subject !== 'string') return null
  return {
    subject: raw.subject,
    eligible: raw.eligible === true,
    badge: asNullableText(raw.badge),
    presentCount: asNumber(raw.present_count),
    requiredCount: asNumber(raw.required_count),
    myReview: parseOwnReview(raw.my_review),
  }
}

export function parseElectiveVerifyResult(raw: unknown): ElectiveVerifyResult | null {
  if (!isRecord(raw) || typeof raw.student_id !== 'string') return null
  return {
    studentId: raw.student_id,
    subject: asText(raw.subject),
    badge: asText(raw.badge),
    academicYearLabel: asNullableText(raw.academic_year_label),
  }
}

async function readJson(response: Response, fallback: string): Promise<unknown> {
  if (!response.ok) throw new Error(await readErrorDetail(response, fallback))
  return response.json()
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

/** Public: needs no login, so the config form can show it before the student signs in. */
export async function getElectiveInsights(options: { subject?: string; signal?: AbortSignal } = {}): Promise<ElectiveInsight[]> {
  const query = options.subject ? `?subject=${encodeURIComponent(options.subject)}` : ''
  const response = await fetch(buildApiUrl(`/api/electives/reviews${query}`), {
    method: 'GET',
    headers: { Accept: 'application/json' },
    signal: options.signal,
  })
  const raw = await readJson(response, 'Could not load elective reviews')
  if (!Array.isArray(raw)) throw new Error('Malformed elective reviews response: expected an array')
  return raw.map(parseElectiveInsight).filter((item): item is ElectiveInsight => item !== null)
}

export async function getElectiveEligibility(options: RequestOptions = {}): Promise<ElectiveEligibility[]> {
  const response = await fetch(
    buildApiUrl('/api/student/electives/eligible'),
    requestInit('GET', options.token, undefined, options.signal),
  )
  const raw = await readJson(response, 'Could not load your electives')
  if (!Array.isArray(raw)) throw new Error('Malformed eligibility response: expected an array')
  return raw.map(parseElectiveEligibility).filter((item): item is ElectiveEligibility => item !== null)
}

export async function submitElectiveReview(draft: ElectiveReviewDraft, options: RequestOptions = {}): Promise<OwnElectiveReview> {
  const response = await fetch(
    buildApiUrl('/api/student/electives/reviews'),
    requestInit('POST', options.token, buildReviewBody(draft), options.signal),
  )
  const raw = await readJson(response, 'Could not save your review')
  const review = parseOwnReview(raw)
  if (!review) throw new Error('Malformed review response from server.')
  return review
}

export async function verifyElectiveCompletion(
  payload: { studentId: string; subject: string; academicYearLabel?: string },
  options: RequestOptions = {},
): Promise<ElectiveVerifyResult> {
  const body: Record<string, unknown> = { student_id: payload.studentId, subject: payload.subject }
  const year = payload.academicYearLabel?.trim()
  if (year) body.academic_year_label = year
  const response = await fetch(
    buildApiUrl('/api/teacher/electives/verify'),
    requestInit('POST', options.token, body, options.signal),
  )
  const result = parseElectiveVerifyResult(await readJson(response, 'Could not verify the student'))
  if (!result) throw new Error('Malformed verification response from server.')
  return result
}
