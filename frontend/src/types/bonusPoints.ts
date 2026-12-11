/** Class types the backend ledger stores. "Other" covers anything not recognised. */
export type BonusClassType = 'Curs' | 'Seminar' | 'Laborator' | 'Other'

export interface BonusPointEntry {
  id: string
  student_id: string
  student_name: string
  teacher_id: string
  teacher_name: string
  class_session_id: string
  /** ISO datetime of the class session the points belong to. */
  session_date: string
  subject: string
  class_type: string
  points: number
  reason: string | null
  is_voided: boolean
  created_at: string
}

export interface BonusPointResult {
  entry: BonusPointEntry
  session_bonus_points: number
  subject_activity_total: number
}

export interface SubjectActivity {
  subject: string
  bonus_total: number
  breakdown_by_type: Record<string, number>
  quiz_total: number
  lab_total: number
  continuous_total: number
  entries: BonusPointEntry[]
}

export interface BonusPointSummaryRow {
  student_id: string
  student_name: string
  group: string
  subject: string
  total_points: number
  breakdown_by_type: Record<string, number>
}

export interface AwardBonusInput {
  class_id: string
  student_id: string
  points: number
  reason?: string
}

export interface BonusLogFilter {
  class_id?: string
  student_id?: string
  subject?: string
  class_type?: string
}

export interface BonusSummaryFilter {
  subject?: string
  group?: string
  class_type?: string
}

/** Payload of the `bonus.awarded` realtime event (see 00 §3.6). */
export interface BonusAwardedEvent {
  subject: string
  points: number
}
