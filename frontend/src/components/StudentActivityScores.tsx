import { useEffect, useState } from 'react'
import { getStudentActivityScores } from '../services/bonusPointService'
import type { SubjectActivity } from '../types/bonusPoints'
import {
  breakdownPills,
  classTypeLabel,
  formatPoints,
  formatSignedPoints,
} from '../utils/bonusPoints'
import { formatSessionDate } from '../utils/resources'
import './BonusPoints.css'

interface Props {
  /** Bump this to reload the scores, for example after a `bonus.awarded` event. */
  refreshKey?: number
}

/** Student "Subject Activity & Scores": one card per enrolled subject. */
export default function StudentActivityScores({ refreshKey = 0 }: Props) {
  const [items, setItems] = useState<SubjectActivity[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    getStudentActivityScores({ signal: controller.signal })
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
    <section className="activity-scores" aria-label="Subject activity and scores">
      {loading && <p className="schedule-empty">Loading activity scores…</p>}
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {!loading && !error && items.length === 0 && (
        <p className="schedule-empty">No subjects yet.</p>
      )}
      {!error && items.length > 0 && (
        <div className="activity-grid">
          {items.map((item) => (
            <ActivityCard key={item.subject} item={item} />
          ))}
        </div>
      )}
    </section>
  )
}

export function ActivityCard({ item }: { item: SubjectActivity }) {
  const pills = breakdownPills(item.breakdown_by_type)
  return (
    <article className="activity-card">
      <h3>{item.subject}</h3>
      <p className="activity-total">{formatPoints(item.continuous_total)}</p>
      {pills.length > 0 || item.quiz_total !== 0 || item.lab_total !== 0 ? (
        <div className="activity-pills">
          {pills.map((pill) => (
            <span key={pill.key} className="activity-pill">
              {pill.label}: {formatSignedPoints(pill.value)}
            </span>
          ))}
          {item.quiz_total !== 0 && (
            <span className="activity-pill">Quizzes: {formatSignedPoints(item.quiz_total)}</span>
          )}
          {item.lab_total !== 0 && (
            <span className="activity-pill">Labs: {formatSignedPoints(item.lab_total)}</span>
          )}
        </div>
      ) : (
        <p className="activity-empty">No points yet this semester.</p>
      )}
      {item.entries.length > 0 && (
        <details className="activity-log">
          <summary>Activity log ({item.entries.length})</summary>
          <ul>
            {item.entries.map((entry) => (
              <li key={entry.id}>
                <span>{formatSessionDate(entry.session_date.slice(0, 10))}</span>
                <span> · {classTypeLabel(entry.class_type)}</span>
                <strong> · {formatSignedPoints(entry.points)}</strong>
                {entry.teacher_name && <span> · {entry.teacher_name}</span>}
                {entry.reason && <span> · “{entry.reason}”</span>}
              </li>
            ))}
          </ul>
        </details>
      )}
    </article>
  )
}
