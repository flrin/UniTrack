export type LabGradeStatus = 'not_submitted' | 'in_progress' | 'completed' | 'excused'
export type LabPenaltySource = 'auto' | 'manual' | 'waived'

export interface LabMilestone {
  id: string
  subject: string
  group_scope: string
  order_index: number
  title: string
  max_points: number
  due_week: number | null
  penalty_per_week: number
  max_penalty: number | null
}

export interface LabGrade {
  id: string
  milestone_id: string
  student_id: string
  status: LabGradeStatus
  raw_score: number | null
  submitted_week: number | null
  due_week: number | null
  weeks_late: number
  penalty_applied: number
  penalty_waived: boolean
  penalty_source: LabPenaltySource
  manual_penalty: number | null
  final_score: number | null
  feedback: string | null
  graded_by_teacher_id: string | null
  updated_at: string
}

export interface LabMatrixRow {
  student_id: string
  student_name: string
  group: string
  total_score: number
  max_possible_score: number
  grades_by_milestone: Record<string, LabGrade>
}

export interface LabMatrix {
  subject: string
  group_scope: string
  current_teaching_week: number | null
  milestones: LabMilestone[]
  rows: LabMatrixRow[]
}

/** One milestone as the teacher edits it. A missing `id` adds a new milestone. */
export interface LabMilestoneDraft {
  id?: string
  title: string
  max_points: number
  due_week: number | null
  penalty_per_week: number
  max_penalty: number | null
}

export interface LabMilestonesUpdate {
  milestones: LabMilestone[]
  recalculated: number
  skipped_manual: number
  skipped_waived: number
}

export interface LabGradeDraft {
  milestone_id: string
  student_id: string
  status: LabGradeStatus
  raw_score: number | null
  submitted_week: number | null
  penalty_waived: boolean
  manual_penalty: number | null
  feedback: string
}

export interface LabGradeSaveResult {
  grade: LabGrade
  total_score: number
}

export interface StudentLabMilestone {
  milestone: LabMilestone
  grade: LabGrade | null
}

export interface StudentLabProgress {
  subject: string
  completed_count: number
  milestone_count: number
  total_score: number
  max_possible_score: number
  milestones: StudentLabMilestone[]
}

/** A subject and group the teacher can open the matrix for. */
export interface LabMatrixScope {
  subject: string
  group: string
}
