export type ResourceType = 'slides' | 'lab_sheet' | 'student_notes' | 'study_guide' | 'link'

export const RESOURCE_TYPE_LABELS: Record<ResourceType, string> = {
  slides: 'Slides',
  lab_sheet: 'Lab sheet',
  student_notes: 'Student notes',
  study_guide: 'Study guide',
  link: 'Link',
}

/** An uploaded file. `download_url` needs a Bearer header; use `openResourceFile` for links. */
export type StoredFile = {
  file_id: string
  filename: string
  content_type: string
  size_bytes: number
  download_url: string
}

/** One class attachment, as returned by the resource endpoints. */
export type CourseResource = {
  id: string
  class_session_id: string
  subject: string
  resource_type: ResourceType
  title: string
  description: string | null
  author_name: string
  author_role: 'teacher' | 'student'
  author_attended_session: boolean
  is_teacher_verified: boolean
  is_pinned: boolean
  external_url: string | null
  file: StoredFile | null
  session_date: string | null
  session_time: string | null
  class_type: string | null
  created_at: string
  /** The current user may delete it (author, or a teacher of the subject). */
  can_manage: boolean
  /** The current user may verify and pin it (teaches the subject). */
  can_verify: boolean
}

export type ResourceCreateInput = {
  title: string
  description?: string
  resource_type: ResourceType
  stored_file_id?: string
  external_url?: string
}

export type ResourceLibraryFilter = {
  resourceType: ResourceType | 'all'
  verifiedOnly: boolean
  search: string
}

export type ResourceDeleteResult = { id: string; file_removed: boolean }
