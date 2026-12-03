import { useEffect, useState } from 'react'
import { getBonusPointSummary } from '../services/bonusPointService'
import type { BonusPointSummaryRow } from '../types/bonusPoints'
import { CLASS_TYPE_FILTERS, buildActivityCsv } from '../utils/bonusPoints'
import './BonusPoints.css'

interface Props {
  /** The teacher's subjects, from their classes. */
  subjects: string[]
  /** Bump to reload after points change. */
  refreshKey?: number
}

function fileSlug(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'activity'
}

/** Teacher view of semester activity totals per student, filterable by class type, exportable as CSV. */
export default function TeacherActivitySummary({ subjects, refreshKey = 0 }: Props) {
  const [subject, setSubject] = useState('')
  const [classType, setClassType] = useState('')
  const [rows, setRows] = useState<BonusPointSummaryRow[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Fall back to the first subject when the selected one is no longer taught.
  const activeSubject = subjects.includes(subject) ? subject : (subjects[0] ?? '')

  useEffect(() => {
    if (!activeSubject) {
      setRows([])
      return
    }
    const controller = new AbortController()
    setLoading(true)
    getBonusPointSummary(
      { subject: activeSubject, class_type: classType || undefined },
      { signal: controller.signal },
    )
      .then((list) => {
        if (controller.signal.aborted) return
        setRows(list)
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
  }, [activeSubject, classType, refreshKey])

  const handleExport = () => {
    const blob = new Blob([buildActivityCsv(rows)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = `activity-${fileSlug(activeSubject)}${classType ? `-${fileSlug(classType)}` : ''}.csv`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  return (
    <section className="dashboard-card" style={{ marginTop: 24 }}>
      <h2>Subject activity totals</h2>
      <p className="intro">Semester bonus points per student. Voided entries are not counted.</p>
      {subjects.length === 0 ? (
        <p className="schedule-empty">No subjects to show yet.</p>
      ) : (
        <>
          <div className="activity-toolbar">
            <label>
              Subject
              <select value={activeSubject} onChange={(event) => setSubject(event.target.value)}>
                {subjects.map((name) => (
                  <option key={name} value={name}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Class type
              <select value={classType} onChange={(event) => setClassType(event.target.value)}>
                {CLASS_TYPE_FILTERS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="secondary-button"
              onClick={handleExport}
              disabled={rows.length === 0}
            >
              Export CSV
            </button>
          </div>
          {error && (
            <p className="error-message" role="alert">
              {error}
            </p>
          )}
          {loading && rows.length === 0 && <p className="schedule-empty">Loading totals…</p>}
          {!loading && !error && rows.length === 0 && (
            <p className="schedule-empty">No activity points recorded for this subject yet.</p>
          )}
          {rows.length > 0 && (
            <table className="activity-table">
              <thead>
                <tr>
                  <th>Student</th>
                  <th>Group</th>
                  <th>Total</th>
                  <th>Lecture</th>
                  <th>Seminar</th>
                  <th>Lab</th>
                  <th>Other</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.student_id}>
                    <td>{row.student_name}</td>
                    <td>{row.group}</td>
                    <td>{row.total_points}</td>
                    <td>{row.breakdown_by_type.Curs ?? 0}</td>
                    <td>{row.breakdown_by_type.Seminar ?? 0}</td>
                    <td>{row.breakdown_by_type.Laborator ?? 0}</td>
                    <td>{row.breakdown_by_type.Other ?? 0}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </>
      )}
    </section>
  )
}
