import { useEffect, useState } from 'react'
import { getStudentLabProgress } from '../services/labMatrixService'
import type { LabGrade, StudentLabProgress } from '../types/labMatrix'
import { formatLabNumber, gradeCellLabel, gradeStatusLabel, labCellTone } from '../utils/labMatrix'
import './BonusPoints.css'
import './LabMatrix.css'

interface Props {
  /** Bump to reload, for example after a bonus or lab change. */
  refreshKey?: number
}

/** Student "Labs" progress: one card per subject with completion, total, and each milestone's grade. */
export default function StudentLabProgress({ refreshKey = 0 }: Props) {
  const [items, setItems] = useState<StudentLabProgress[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    getStudentLabProgress({ signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return
        setItems(list)
        setError(null)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setError(err instanceof Error ? err.message : String(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [refreshKey])

  return (
    <section className="lab-progress" aria-label="Lab progress">
      {loading && <p className="schedule-empty">Loading lab progress…</p>}
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {!loading && !error && items.length === 0 && (
        <p className="schedule-empty">No lab milestones for your groups yet.</p>
      )}
      {!error && items.length > 0 && (
        <div className="activity-grid">
          {items.map((item) => (
            <StudentLabSubjectCard item={item} key={item.subject} />
          ))}
        </div>
      )}
    </section>
  )
}

function milestoneGradeText(grade: LabGrade | null, maxPoints: number): string {
  if (!grade) return 'Not graded'
  if (grade.final_score === null) return gradeStatusLabel(grade.status)
  return gradeCellLabel(grade, maxPoints)
}

export function StudentLabSubjectCard({ item }: { item: StudentLabProgress }) {
  const percent = item.milestone_count === 0 ? 0 : Math.round((item.completed_count / item.milestone_count) * 100)
  return (
    <article className="activity-card lab-subject-card">
      <h3>{item.subject} · Labs</h3>
      <p className="lab-progress-count">
        {item.completed_count}/{item.milestone_count} completed
      </p>
      <div
        aria-valuemax={100}
        aria-valuemin={0}
        aria-valuenow={percent}
        className="lab-progress-track"
        role="progressbar"
      >
        <div className="lab-progress-fill" style={{ width: `${percent}%` }} />
      </div>
      <p className="activity-total">
        {formatLabNumber(item.total_score)}/{formatLabNumber(item.max_possible_score)} pts
      </p>
      <ul className="lab-chips">
        {item.milestones.map(({ milestone, grade }) => (
          <li className={`lab-chip lab-chip--${labCellTone(grade ?? undefined)}`} key={milestone.id}>
            <span className="lab-chip-title">{milestone.title}</span>
            <span>{milestoneGradeText(grade, milestone.max_points)}</span>
            {grade?.feedback && <span className="lab-feedback">“{grade.feedback}”</span>}
          </li>
        ))}
      </ul>
    </article>
  )
}
