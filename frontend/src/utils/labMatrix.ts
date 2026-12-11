import type {
  LabGrade,
  LabGradeDraft,
  LabGradeStatus,
  LabMatrixScope,
  LabMilestone,
  LabMilestoneDraft,
} from '../types/labMatrix'
import type { TeacherClass } from '../types/teacher'

export const MAX_MILESTONES = 20
export const MAX_LAB_POINTS = 100
export const MAX_DUE_WEEK = 30

export const GRADE_STATUS_OPTIONS: ReadonlyArray<{ value: LabGradeStatus; label: string }> = [
  { value: 'completed', label: 'Completed' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'excused', label: 'Excused' },
  { value: 'not_submitted', label: 'Not submitted' },
]

export function gradeStatusLabel(status: LabGradeStatus | string): string {
  return GRADE_STATUS_OPTIONS.find((option) => option.value === status)?.label ?? status
}

function round2(value: number): number {
  return Math.round(value * 100) / 100 + 0
}

function trimNumber(value: number): string {
  return String(Number(value.toFixed(2)))
}

/** "8", "7.5", "7.25": at most two decimals, no trailing zeros. */
export function formatLabNumber(value: number): string {
  return trimNumber(value)
}

/** Text input to number: blank becomes null, anything else is parsed (NaN is caught by validation). */
export function parseOptionalNumber(text: string): number | null {
  const trimmed = text.trim()
  if (!trimmed) return null
  return Number(trimmed.replace(',', '.'))
}

export type LabCellTone = 'empty' | 'graded' | 'late' | 'open' | 'waived'

export function labCellTone(grade: LabGrade | undefined): LabCellTone {
  if (!grade) return 'empty'
  if (grade.final_score === null) return 'open'
  if (grade.penalty_waived) return 'waived'
  if (grade.penalty_applied > 0) return 'late'
  return 'graded'
}

export interface PenaltyPreview {
  weeksLate: number
  penalty: number
  finalScore: number | null
}

/**
 * Mirrors backend/lab_matrix.calculate_final_grade so the editor can preview the result before saving.
 * The server stays the source of truth.
 */
export function previewPenalty(
  milestone: Pick<LabMilestone, 'due_week' | 'penalty_per_week' | 'max_penalty'>,
  draft: Pick<LabGradeDraft, 'raw_score' | 'submitted_week' | 'penalty_waived' | 'manual_penalty'>,
): PenaltyPreview {
  const weeksLate =
    milestone.due_week !== null && draft.submitted_week !== null
      ? Math.max(0, draft.submitted_week - milestone.due_week)
      : 0

  let penalty: number
  if (draft.penalty_waived) {
    penalty = 0
  } else if (draft.manual_penalty !== null) {
    penalty = draft.manual_penalty
  } else {
    let suggested = weeksLate * milestone.penalty_per_week
    if (milestone.max_penalty !== null) suggested = Math.min(suggested, milestone.max_penalty)
    penalty = round2(suggested)
  }

  const finalScore = draft.raw_score === null ? null : round2(Math.max(0, draft.raw_score - penalty))
  return { weeksLate, penalty, finalScore }
}

/** Short label for a matrix cell, for example "8/10 (-2 late)" or "Waived". */
export function gradeCellLabel(grade: LabGrade | undefined, maxPoints: number): string {
  if (!grade) return 'Not graded'
  if (grade.final_score === null) return gradeStatusLabel(grade.status)

  const score = `${trimNumber(grade.final_score)}/${trimNumber(maxPoints)}`
  if (grade.penalty_waived) return `${score} (waived)`
  if (grade.penalty_applied > 0) {
    const reason = grade.penalty_source === 'manual' ? 'pts' : 'late'
    return `${score} (-${trimNumber(grade.penalty_applied)} ${reason})`
  }
  return score
}

/** Text under the grade editor: "2 weeks late -> -2 pts" or "On time". */
export function penaltyPreviewText(preview: PenaltyPreview, waived: boolean): string {
  if (waived) return 'Penalty waived'
  if (preview.weeksLate === 0 && preview.penalty === 0) return 'On time, no penalty'
  return `${preview.weeksLate} ${preview.weeksLate === 1 ? 'week' : 'weeks'} late -> -${trimNumber(preview.penalty)} pts`
}

export function validateGradeDraft(
  draft: LabGradeDraft,
  milestone: Pick<LabMilestone, 'max_points'>,
): { ok: true } | { ok: false; error: string } {
  if (draft.raw_score !== null) {
    if (!Number.isFinite(draft.raw_score) || draft.raw_score < 0) {
      return { ok: false, error: 'The raw score must be zero or more.' }
    }
    if (draft.raw_score > milestone.max_points) {
      return { ok: false, error: `The raw score cannot exceed ${trimNumber(milestone.max_points)}.` }
    }
  }
  if (draft.manual_penalty !== null && (!Number.isFinite(draft.manual_penalty) || draft.manual_penalty < 0)) {
    return { ok: false, error: 'A manual penalty must be zero or more.' }
  }
  if (draft.submitted_week !== null && (!Number.isInteger(draft.submitted_week) || draft.submitted_week < 1)) {
    return { ok: false, error: 'The submitted week must be a whole number from 1.' }
  }
  if (draft.feedback.length > 500) {
    return { ok: false, error: 'Feedback can have at most 500 characters.' }
  }
  return { ok: true }
}

export function validateMilestoneDrafts(
  drafts: readonly LabMilestoneDraft[],
): { ok: true } | { ok: false; error: string } {
  if (drafts.length === 0) return { ok: false, error: 'Keep at least one milestone.' }
  if (drafts.length > MAX_MILESTONES) return { ok: false, error: `At most ${MAX_MILESTONES} milestones.` }
  for (const draft of drafts) {
    if (!draft.title.trim()) return { ok: false, error: 'Every milestone needs a title.' }
    if (!(draft.max_points > 0 && draft.max_points <= MAX_LAB_POINTS)) {
      return { ok: false, error: `Maximum points must be above 0 and at most ${MAX_LAB_POINTS}.` }
    }
    if (draft.due_week !== null && !(Number.isInteger(draft.due_week) && draft.due_week >= 1 && draft.due_week <= MAX_DUE_WEEK)) {
      return { ok: false, error: `Due weeks must be between 1 and ${MAX_DUE_WEEK}.` }
    }
    if (!(draft.penalty_per_week >= 0)) return { ok: false, error: 'Penalty per week cannot be negative.' }
    if (draft.max_penalty !== null && !(draft.max_penalty >= 0)) {
      return { ok: false, error: 'The penalty cap cannot be negative.' }
    }
  }
  return { ok: true }
}

/** Subject and group pairs from the teacher's classes, without duplicates, in alphabetical order. */
export function matrixScopesFromClasses(classes: readonly TeacherClass[]): LabMatrixScope[] {
  const seen = new Map<string, LabMatrixScope>()
  for (const item of classes) {
    const subject = item.subject?.trim()
    const group = (item.required_group || item.group || '').trim()
    if (!subject || !group) continue
    const key = `${subject.toLowerCase()}|${group.toLowerCase()}`
    if (!seen.has(key)) seen.set(key, { subject, group })
  }
  return [...seen.values()].sort(
    (a, b) => a.subject.localeCompare(b.subject) || a.group.localeCompare(b.group),
  )
}

export function scopeKey(scope: LabMatrixScope): string {
  return `${scope.subject}|${scope.group}`
}
