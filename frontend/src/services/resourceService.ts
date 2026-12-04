import { openExternal } from '../platform/external'
import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  CourseResource,
  ResourceCreateInput,
  ResourceDeleteResult,
  ResourceLibraryFilter,
  ResourceType,
  StoredFile,
} from '../types/resources'
import { buildLibraryQuery } from '../utils/resources'

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

const RESOURCE_TYPES: readonly ResourceType[] = ['slides', 'lab_sheet', 'student_notes', 'study_guide', 'link']

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function parseStoredFile(raw: unknown): StoredFile | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (
    typeof record.file_id !== 'string' ||
    typeof record.filename !== 'string' ||
    typeof record.content_type !== 'string' ||
    typeof record.size_bytes !== 'number' ||
    typeof record.download_url !== 'string'
  ) {
    return null
  }
  return {
    file_id: record.file_id,
    filename: record.filename,
    content_type: record.content_type,
    size_bytes: record.size_bytes,
    download_url: record.download_url,
  }
}

/** Parses one resource. Returns null when a required field is missing or malformed. */
export function parseCourseResource(raw: unknown): CourseResource | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (
    typeof record.id !== 'string' ||
    typeof record.class_session_id !== 'string' ||
    typeof record.subject !== 'string' ||
    !RESOURCE_TYPES.includes(record.resource_type as ResourceType) ||
    typeof record.title !== 'string' ||
    typeof record.author_name !== 'string' ||
    (record.author_role !== 'teacher' && record.author_role !== 'student') ||
    typeof record.created_at !== 'string'
  ) {
    return null
  }
  return {
    id: record.id,
    class_session_id: record.class_session_id,
    subject: record.subject,
    resource_type: record.resource_type as ResourceType,
    title: record.title,
    description: asString(record.description),
    author_name: record.author_name,
    author_role: record.author_role,
    author_attended_session: record.author_attended_session === true,
    is_teacher_verified: record.is_teacher_verified === true,
    is_pinned: record.is_pinned === true,
    external_url: asString(record.external_url),
    file: parseStoredFile(record.file),
    session_date: asString(record.session_date),
    session_time: asString(record.session_time),
    class_type: asString(record.class_type),
    created_at: record.created_at,
    can_manage: record.can_manage === true,
    can_verify: record.can_verify === true,
  }
}

function parseList(raw: unknown, label: string): CourseResource[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Malformed ${label} response: expected an array`)
  }
  return raw
    .map((item) => parseCourseResource(item))
    .filter((item): item is CourseResource => item !== null)
}

async function requestJson(path: string, init: RequestInit, fallback: string): Promise<unknown> {
  const response = await fetch(buildApiUrl(path), init)
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, fallback))
  }
  return response.json() as Promise<unknown>
}

export async function getClassResources(classId: string, options: RequestOptions = {}): Promise<CourseResource[]> {
  const raw = await requestJson(
    `/api/sessions/${encodeURIComponent(classId)}/resources`,
    { method: 'GET', headers: getAuthHeaders(options.token), signal: options.signal },
    'Could not load class materials',
  )
  return parseList(raw, 'class resources')
}

export async function getSubjectResources(
  subject: string,
  filter: ResourceLibraryFilter,
  options: RequestOptions = {},
): Promise<CourseResource[]> {
  const raw = await requestJson(
    `/api/subjects/${encodeURIComponent(subject)}/resources${buildLibraryQuery(filter)}`,
    { method: 'GET', headers: getAuthHeaders(options.token), signal: options.signal },
    'Could not load the resource library',
  )
  return parseList(raw, 'resource library')
}

export async function createClassResource(
  classId: string,
  input: ResourceCreateInput,
  options: RequestOptions = {},
): Promise<CourseResource> {
  const raw = await requestJson(
    `/api/sessions/${encodeURIComponent(classId)}/resources`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders(options.token) },
      body: JSON.stringify(input),
    },
    'Could not add the material',
  )
  const saved = parseCourseResource(raw)
  if (!saved) throw new Error('Malformed resource response from server.')
  return saved
}

export async function uploadResourceFile(file: File, options: RequestOptions = {}): Promise<StoredFile> {
  const body = new FormData()
  body.append('file', file)
  const raw = await requestJson(
    '/api/files/upload',
    { method: 'POST', headers: getAuthHeaders(options.token), body },
    'Could not upload the file',
  )
  const stored = parseStoredFile(raw)
  if (!stored) throw new Error('Malformed upload response from server.')
  return stored
}

/** Opens a stored file in a new tab. A short-lived grant is requested first, so no token is kept in the page. */
export async function openResourceFile(file: StoredFile, options: RequestOptions = {}): Promise<void> {
  const raw = await requestJson(
    `/api/files/${encodeURIComponent(file.file_id)}/download-token`,
    { method: 'POST', headers: getAuthHeaders(options.token) },
    'Could not open the file',
  )
  const url = (raw as { url?: unknown }).url
  if (typeof url !== 'string') throw new Error('Malformed download response from server.')
  await openExternal(buildApiUrl(url))
}

export async function setResourceVerification(
  resourceId: string,
  change: { is_teacher_verified: boolean; is_pinned: boolean },
  options: RequestOptions = {},
): Promise<CourseResource> {
  const raw = await requestJson(
    `/api/teacher/resources/${encodeURIComponent(resourceId)}/verify`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json', ...getAuthHeaders(options.token) },
      body: JSON.stringify(change),
    },
    'Could not update the material',
  )
  const saved = parseCourseResource(raw)
  if (!saved) throw new Error('Malformed resource response from server.')
  return saved
}

export async function deleteResource(resourceId: string, options: RequestOptions = {}): Promise<ResourceDeleteResult> {
  const raw = await requestJson(
    `/api/resources/${encodeURIComponent(resourceId)}`,
    { method: 'DELETE', headers: getAuthHeaders(options.token) },
    'Could not delete the material',
  )
  const record = (raw ?? {}) as Record<string, unknown>
  return {
    id: typeof record.id === 'string' ? record.id : resourceId,
    file_removed: record.file_removed === true,
  }
}
