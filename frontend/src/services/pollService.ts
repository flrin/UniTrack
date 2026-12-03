import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  Poll,
  PollDraft,
  PollMode,
  PollMyResponse,
  PollOpenedEvent,
  PollOption,
  PollResultRow,
  PollSelectionMode,
} from '../types/poll'
import { buildPollBody } from '../utils/polls'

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

function asNullableBoolean(value: unknown): boolean | null {
  return typeof value === 'boolean' ? value : null
}

const MODES: readonly PollMode[] = ['poll', 'quiz']
const SELECTION_MODES: readonly PollSelectionMode[] = ['single_choice', 'multi_choice']

function parseOption(raw: unknown): PollOption | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  return {
    id: raw.id,
    text: asText(raw.text),
    orderIndex: asNumber(raw.order_index),
    count: asNumber(raw.count),
    percentage: asNumber(raw.percentage),
    isCorrect: asNullableBoolean(raw.is_correct),
  }
}

function parseMyResponse(raw: unknown): PollMyResponse | null {
  if (!isRecord(raw)) return null
  return {
    selectedOptionIds: Array.isArray(raw.selected_option_ids)
      ? raw.selected_option_ids.filter((id): id is string => typeof id === 'string')
      : [],
    pointsEarned: asNullableNumber(raw.points_earned),
    isCorrect: asNullableBoolean(raw.is_correct),
    submittedAt: asText(raw.submitted_at),
  }
}

export function parsePoll(raw: unknown): Poll | null {
  if (!isRecord(raw) || typeof raw.id !== 'string') return null
  const mode = MODES.includes(raw.mode as PollMode) ? (raw.mode as PollMode) : 'poll'
  const selectionMode = SELECTION_MODES.includes(raw.selection_mode as PollSelectionMode)
    ? (raw.selection_mode as PollSelectionMode)
    : 'single_choice'
  const options = Array.isArray(raw.options)
    ? raw.options.map(parseOption).filter((item): item is PollOption => item !== null)
    : []
  return {
    id: raw.id,
    classSessionId: asText(raw.class_session_id),
    subject: asText(raw.subject),
    classType: asNullableText(raw.class_type),
    mode,
    selectionMode,
    question: asText(raw.question),
    isAnonymous: raw.is_anonymous === true,
    partialCredit: raw.partial_credit === true,
    maxPoints: asNumber(raw.max_points),
    status: raw.status === 'closed' ? 'closed' : 'open',
    durationSeconds: asNullableNumber(raw.duration_seconds),
    openedAt: asText(raw.opened_at),
    expiresAt: asNullableText(raw.expires_at),
    closedAt: asNullableText(raw.closed_at),
    totalResponses: asNumber(raw.total_responses),
    resultsVisible: raw.results_visible === true,
    options: options.sort((a, b) => a.orderIndex - b.orderIndex),
    myResponse: parseMyResponse(raw.my_response),
  }
}

export function parsePollResultRow(raw: unknown): PollResultRow | null {
  if (!isRecord(raw)) return null
  return {
    studentName: asText(raw.student_name),
    group: asText(raw.group),
    selectedOptionIds: Array.isArray(raw.selected_option_ids)
      ? raw.selected_option_ids.filter((id): id is string => typeof id === 'string')
      : [],
    pointsEarned: asNullableNumber(raw.points_earned),
    isCorrect: asNullableBoolean(raw.is_correct),
    submittedAt: asText(raw.submitted_at),
  }
}

export function parsePollOpenedEvent(payload: unknown): PollOpenedEvent | null {
  if (!isRecord(payload) || typeof payload.poll_id !== 'string') return null
  return {
    pollId: payload.poll_id,
    classSessionId: asText(payload.class_session_id),
    subject: asText(payload.subject),
    mode: payload.mode === 'quiz' ? 'quiz' : 'poll',
    question: asText(payload.question),
    expiresAt: asNullableText(payload.expires_at),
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

function parsePollOrThrow(raw: unknown): Poll {
  const poll = parsePoll(raw)
  if (!poll) throw new Error('Malformed poll response from server.')
  return poll
}

export async function listSessionPolls(classId: string, options: RequestOptions = {}): Promise<Poll[]> {
  const response = await fetch(
    buildApiUrl(`/api/sessions/${encodeURIComponent(classId)}/polls`),
    requestInit('GET', options.token, undefined, options.signal),
  )
  const rawList = await readJson(response, 'Could not load polls')
  if (!Array.isArray(rawList)) throw new Error('Malformed polls response: expected an array')
  return rawList.map(parsePoll).filter((item): item is Poll => item !== null)
}

export async function createPoll(draft: PollDraft, options: RequestOptions = {}): Promise<Poll> {
  const response = await fetch(
    buildApiUrl('/api/teacher/polls'),
    requestInit('POST', options.token, buildPollBody(draft), options.signal),
  )
  return parsePollOrThrow(await readJson(response, 'Could not open the poll'))
}

export async function extendPoll(pollId: string, addSeconds: number, options: RequestOptions = {}): Promise<Poll> {
  const response = await fetch(
    buildApiUrl(`/api/teacher/polls/${encodeURIComponent(pollId)}/extend`),
    requestInit('POST', options.token, { add_seconds: addSeconds }, options.signal),
  )
  return parsePollOrThrow(await readJson(response, 'Could not extend the timer'))
}

export async function closePoll(pollId: string, options: RequestOptions = {}): Promise<Poll> {
  const response = await fetch(
    buildApiUrl(`/api/teacher/polls/${encodeURIComponent(pollId)}/close`),
    requestInit('POST', options.token, undefined, options.signal),
  )
  return parsePollOrThrow(await readJson(response, 'Could not close the poll'))
}

export async function respondToPoll(pollId: string, optionIds: string[], options: RequestOptions = {}): Promise<Poll> {
  const response = await fetch(
    buildApiUrl(`/api/polls/${encodeURIComponent(pollId)}/respond`),
    requestInit('POST', options.token, { option_ids: optionIds }, options.signal),
  )
  return parsePollOrThrow(await readJson(response, 'Could not send your answer'))
}

export async function getPollResults(
  pollId: string,
  options: RequestOptions = {},
): Promise<{ poll: Poll; responses: PollResultRow[] }> {
  const response = await fetch(
    buildApiUrl(`/api/teacher/polls/${encodeURIComponent(pollId)}/results`),
    requestInit('GET', options.token, undefined, options.signal),
  )
  const raw = await readJson(response, 'Could not load the results')
  if (!isRecord(raw)) throw new Error('Malformed results response from server.')
  const responses = Array.isArray(raw.responses)
    ? raw.responses.map(parsePollResultRow).filter((item): item is PollResultRow => item !== null)
    : []
  return { poll: parsePollOrThrow(raw.poll), responses }
}
