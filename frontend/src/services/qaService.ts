import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { QAArchiveDay, QAModerationPatch, QAQuestion } from '../types/qa'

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

/** Maps one question. Any author-like field the server might send is ignored: none is ever read here. */
export function parseQAQuestion(raw: unknown): QAQuestion | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    classSessionId: asText(raw.class_session_id),
    subject: asText(raw.subject),
    body: asText(raw.body),
    upvoteCount: asNumber(raw.upvote_count),
    isAnswered: raw.is_answered === true,
    teacherReply: asNullableText(raw.teacher_reply),
    isPinned: raw.is_pinned === true,
    isHidden: raw.is_hidden === true,
    createdAt: asText(raw.created_at),
    hasUpvoted: raw.has_upvoted === true,
  }
}

export function parseQAArchive(raw: unknown): QAArchiveDay[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((day): QAArchiveDay | null => {
      if (!isRecord(day) || typeof day.session_date !== 'string') return null
      const questions = Array.isArray(day.questions)
        ? day.questions.map(parseQAQuestion).filter((item): item is QAQuestion => item !== null)
        : []
      return { sessionDate: day.session_date, questions }
    })
    .filter((item): item is QAArchiveDay => item !== null)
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

function parseQuestionOrThrow(raw: unknown): QAQuestion {
  const question = parseQAQuestion(raw)
  if (!question) throw new Error('Malformed question response from server.')
  return question
}

export async function listSessionQA(
  classId: string,
  options: RequestOptions & { includeHidden?: boolean } = {},
): Promise<QAQuestion[]> {
  const query = options.includeHidden ? '?include_hidden=true' : ''
  const response = await fetch(
    buildApiUrl(`/api/sessions/${encodeURIComponent(classId)}/qa${query}`),
    requestInit('GET', options.token, undefined, options.signal),
  )
  const raw = await readJson(response, 'Could not load the questions')
  if (!Array.isArray(raw)) throw new Error('Malformed questions response: expected an array')
  return raw.map(parseQAQuestion).filter((item): item is QAQuestion => item !== null)
}

/** Posts an anonymous question. The server rejects a student who is not checked in as Present (403). */
export async function askQuestion(classId: string, text: string, options: RequestOptions = {}): Promise<QAQuestion> {
  const response = await fetch(
    buildApiUrl(`/api/sessions/${encodeURIComponent(classId)}/qa`),
    requestInit('POST', options.token, { body: text.trim() }, options.signal),
  )
  return parseQuestionOrThrow(await readJson(response, 'Could not post your question'))
}

/** Toggles the student's upvote. The returned question carries the new count and `hasUpvoted`. */
export async function toggleQAUpvote(questionId: string, options: RequestOptions = {}): Promise<QAQuestion> {
  const response = await fetch(
    buildApiUrl(`/api/qa/${encodeURIComponent(questionId)}/upvote`),
    requestInit('POST', options.token, undefined, options.signal),
  )
  return parseQuestionOrThrow(await readJson(response, 'Could not update your upvote'))
}

export async function moderateQuestion(
  questionId: string,
  patch: QAModerationPatch,
  options: RequestOptions = {},
): Promise<QAQuestion> {
  // Send only the keys the teacher changed, so an omitted field is left as it was on the server.
  const body: Record<string, unknown> = {}
  if (patch.isAnswered !== undefined) body.is_answered = patch.isAnswered
  if (patch.teacherReply !== undefined) body.teacher_reply = patch.teacherReply
  if (patch.isPinned !== undefined) body.is_pinned = patch.isPinned
  if (patch.isHidden !== undefined) body.is_hidden = patch.isHidden
  const response = await fetch(
    buildApiUrl(`/api/teacher/qa/${encodeURIComponent(questionId)}`),
    requestInit('PATCH', options.token, body, options.signal),
  )
  return parseQuestionOrThrow(await readJson(response, 'Could not update the question'))
}

export async function getSubjectArchive(subject: string, options: RequestOptions = {}): Promise<QAArchiveDay[]> {
  const response = await fetch(
    buildApiUrl(`/api/subjects/${encodeURIComponent(subject)}/qa-archive`),
    requestInit('GET', options.token, undefined, options.signal),
  )
  return parseQAArchive(await readJson(response, 'Could not load the archive'))
}
