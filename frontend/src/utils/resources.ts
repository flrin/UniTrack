import type { CourseResource, ResourceCreateInput, ResourceLibraryFilter, ResourceType } from '../types/resources'

export const MAX_RESOURCE_TITLE_LENGTH = 120
export const MAX_RESOURCE_DESCRIPTION_LENGTH = 500
/** Mirrors `ALLOWED_EXTENSIONS` in backend/storage.py. The server is the authority. */
export const ALLOWED_UPLOAD_EXTENSIONS: readonly string[] = [
  '.pdf', '.pptx', '.ppt', '.docx', '.doc', '.txt', '.md',
  '.png', '.jpg', '.jpeg', '.webp', '.zip',
  '.c', '.cpp', '.h', '.py', '.java', '.js', '.ts',
]
export const MAX_UPLOAD_BYTES = 15 * 1024 * 1024

const ALL_TYPES: readonly ResourceType[] = ['slides', 'lab_sheet', 'student_notes', 'study_guide', 'link']
const STUDENT_TYPES: readonly ResourceType[] = ['student_notes', 'study_guide', 'link']

export function resourceTypesFor(role: 'teacher' | 'student'): readonly ResourceType[] {
  return role === 'teacher' ? ALL_TYPES : STUDENT_TYPES
}

export function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.')
  return dot >= 0 ? name.slice(dot).toLowerCase() : ''
}

/** Returns an error message for a file the server would refuse, or null. */
export function checkResourceFile(file: { name: string; size: number }): string | null {
  if (!ALLOWED_UPLOAD_EXTENSIONS.includes(fileExtension(file.name))) {
    return `Files of type ${fileExtension(file.name) || 'this kind'} are not allowed.`
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return 'The file is larger than 15 MB.'
  }
  if (file.size === 0) {
    return 'The file is empty.'
  }
  return null
}

export function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value)
    return url.protocol === 'http:' || url.protocol === 'https:'
  } catch {
    return false
  }
}

export interface ResourceDraft {
  title: string
  description: string
  resourceType: ResourceType
  externalUrl: string
}

export type ResourceBuildResult = { ok: true; input: ResourceCreateInput } | { ok: false; error: string }

/** First validation message for the composer fields, or null. `hasFile` means a file is attached or chosen. */
export function validateResourceDraft(draft: ResourceDraft, role: 'teacher' | 'student', hasFile: boolean): string | null {
  const title = draft.title.trim()
  if (!title) return 'Give the material a title.'
  if (title.length > MAX_RESOURCE_TITLE_LENGTH) {
    return `Keep the title under ${MAX_RESOURCE_TITLE_LENGTH} characters.`
  }
  if (draft.description.trim().length > MAX_RESOURCE_DESCRIPTION_LENGTH) {
    return `Keep the description under ${MAX_RESOURCE_DESCRIPTION_LENGTH} characters.`
  }
  if (!resourceTypesFor(role).includes(draft.resourceType)) {
    return 'Students can share notes, study guides, and links only.'
  }
  const externalUrl = draft.externalUrl.trim()
  if (externalUrl && !isHttpUrl(externalUrl)) {
    return 'The link must start with http:// or https://.'
  }
  if (!hasFile && !externalUrl) {
    return 'Attach a file or paste a link.'
  }
  return null
}

/** Builds the create request. `storedFileId` is the id of the file already uploaded, if any. */
export function buildResourceInput(
  draft: ResourceDraft,
  role: 'teacher' | 'student',
  storedFileId: string | null,
): ResourceBuildResult {
  const error = validateResourceDraft(draft, role, storedFileId !== null)
  if (error) return { ok: false, error }

  const title = draft.title.trim()
  const description = draft.description.trim()
  const externalUrl = draft.externalUrl.trim()
  const input: ResourceCreateInput = { title, resource_type: draft.resourceType }
  if (description) input.description = description
  if (storedFileId) input.stored_file_id = storedFileId
  if (externalUrl) input.external_url = externalUrl
  return { ok: true, input }
}

export interface ResourceBadge {
  key: 'official' | 'verified' | 'attended' | 'pinned'
  label: string
}

/** Verification signals. "Official" marks teacher posts; "Teacher-verified" marks approved student posts. */
export function resourceBadges(
  item: Pick<CourseResource, 'author_role' | 'is_teacher_verified' | 'author_attended_session' | 'is_pinned'>,
): ResourceBadge[] {
  const badges: ResourceBadge[] = []
  if (item.author_role === 'teacher') badges.push({ key: 'official', label: 'Official material' })
  if (item.author_role === 'student' && item.is_teacher_verified) {
    badges.push({ key: 'verified', label: '✓ Teacher-verified' })
  }
  if (item.author_attended_session) badges.push({ key: 'attended', label: '● Attended session' })
  if (item.is_pinned) badges.push({ key: 'pinned', label: 'Pinned' })
  return badges
}

export function buildLibraryQuery(filter: ResourceLibraryFilter): string {
  const params = new URLSearchParams()
  if (filter.resourceType !== 'all') params.set('resource_type', filter.resourceType)
  if (filter.verifiedOnly) params.set('verified_only', 'true')
  const search = filter.search.trim()
  if (search) params.set('search', search)
  const query = params.toString()
  return query ? `?${query}` : ''
}

export function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

const DATE_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Bucharest',
  weekday: 'short',
  day: '2-digit',
  month: 'short',
  year: 'numeric',
})

/** "2026-11-10" -> "Tue, 10 Nov 2026". Null or bad input gives "Unscheduled". */
export function formatSessionDate(isoDate: string | null): string {
  if (!isoDate) return 'Unscheduled'
  const date = new Date(`${isoDate}T12:00:00Z`)
  return Number.isNaN(date.getTime()) ? 'Unscheduled' : DATE_FORMAT.format(date)
}

export interface ResourceGroup {
  key: string
  label: string
  items: CourseResource[]
}

/** Groups items by class date, keeping the order they arrive in. */
export function groupByDate(items: readonly CourseResource[]): ResourceGroup[] {
  const groups: ResourceGroup[] = []
  for (const item of items) {
    const key = item.session_date ?? 'unscheduled'
    const last = groups[groups.length - 1]
    if (last && last.key === key) {
      last.items.push(item)
    } else {
      groups.push({ key, label: formatSessionDate(item.session_date), items: [item] })
    }
  }
  return groups
}

/** Distinct subjects, sorted, for the library picker. */
export function uniqueSubjects(items: readonly { subject: string }[]): string[] {
  const seen = new Set<string>()
  for (const item of items) {
    const subject = item.subject.trim()
    if (subject) seen.add(subject)
  }
  return [...seen].sort((a, b) => a.localeCompare(b))
}
