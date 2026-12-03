import { useState, type FormEvent } from 'react'
import { saveLabGrade } from '../services/labMatrixService'
import type { LabGrade, LabGradeDraft, LabGradeStatus, LabMatrixRow, LabMilestone } from '../types/labMatrix'
import {
  GRADE_STATUS_OPTIONS,
  MAX_DUE_WEEK,
  formatLabNumber,
  parseOptionalNumber,
  penaltyPreviewText,
  previewPenalty,
  validateGradeDraft,
} from '../utils/labMatrix'

interface Props {
  student: LabMatrixRow
  milestone: LabMilestone
  grade: LabGrade | null
  currentWeek: number | null
  onCancel: () => void
  onSaved: () => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Grades one cell. The penalty preview is computed with the same rule the server applies. */
export default function LabGradeEditor({ student, milestone, grade, currentWeek, onCancel, onSaved }: Props) {
  const [status, setStatus] = useState<LabGradeStatus>(grade?.status ?? 'completed')
  const [rawText, setRawText] = useState(grade?.raw_score != null ? String(grade.raw_score) : '')
  const [weekText, setWeekText] = useState(
    grade?.submitted_week != null
      ? String(grade.submitted_week)
      : currentWeek != null
        ? String(currentWeek)
        : '',
  )
  const [waived, setWaived] = useState<boolean>(grade?.penalty_waived ?? false)
  const [manualText, setManualText] = useState(grade?.manual_penalty != null ? String(grade.manual_penalty) : '')
  const [feedback, setFeedback] = useState(grade?.feedback ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const draft: LabGradeDraft = {
    milestone_id: milestone.id,
    student_id: student.student_id,
    status,
    raw_score: parseOptionalNumber(rawText),
    submitted_week: parseOptionalNumber(weekText),
    penalty_waived: waived,
    manual_penalty: waived ? null : parseOptionalNumber(manualText),
    feedback,
  }
  const preview = previewPenalty(milestone, draft)

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const check = validateGradeDraft(draft, milestone)
    if (!check.ok) {
      setError(check.error)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await saveLabGrade(draft)
      onSaved()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form className="lab-editor" onSubmit={handleSubmit} aria-label={`Grade ${milestone.title} for ${student.student_name}`}>
      <div className="lab-editor-header">
        <strong>
          {student.student_name} · {milestone.title}
        </strong>
        <span className="lab-due">
          max {formatLabNumber(milestone.max_points)}
          {milestone.due_week !== null ? ` · due week ${milestone.due_week}` : ' · no due week'}
        </span>
      </div>

      <div className="lab-editor-grid">
        <label>
          Status
          <select value={status} onChange={(event) => setStatus(event.target.value as LabGradeStatus)}>
            {GRADE_STATUS_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Raw score
          <input
            type="number"
            inputMode="decimal"
            min={0}
            max={milestone.max_points}
            step={0.25}
            value={rawText}
            onChange={(event) => setRawText(event.target.value)}
          />
        </label>
        <label>
          Submitted week
          <input
            type="number"
            min={1}
            max={MAX_DUE_WEEK}
            step={1}
            value={weekText}
            onChange={(event) => setWeekText(event.target.value)}
          />
        </label>
        <label className="lab-checkbox">
          <input
            type="checkbox"
            checked={waived}
            onChange={(event) => setWaived(event.target.checked)}
          />
          Waive late penalty
        </label>
        <label>
          Manual penalty
          <input
            type="number"
            inputMode="decimal"
            min={0}
            step={0.25}
            disabled={waived}
            value={manualText}
            placeholder="Use the rule"
            onChange={(event) => setManualText(event.target.value)}
          />
        </label>
        <label className="lab-feedback-field">
          Feedback
          <textarea
            maxLength={500}
            rows={2}
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
          />
        </label>
      </div>

      <p className="lab-preview" aria-live="polite">
        {penaltyPreviewText(preview, waived)}
        {preview.finalScore !== null ? ` · final ${formatLabNumber(preview.finalScore)}` : ''}
      </p>
      {error && (
        <p className="bonus-error" role="alert">
          {error}
        </p>
      )}
      <div className="lab-editor-actions">
        <button type="submit" className="bonus-btn" disabled={busy}>
          Save grade
        </button>
        <button type="button" className="bonus-btn bonus-btn--ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  )
}
