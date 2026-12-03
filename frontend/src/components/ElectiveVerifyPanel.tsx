import { useState } from 'react'
import { verifyElectiveCompletion } from '../services/electiveReviewService'
import './ElectiveReviews.css'

interface Props {
  /** The optional course of the selected class. */
  subject: string
  students: ReadonlyArray<{ id: string; name: string; group: string }>
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** A teacher of an optional course marks a student's completion, which unlocks their review. */
export default function ElectiveVerifyPanel({ subject, students }: Props) {
  const [studentId, setStudentId] = useState('')
  const [academicYear, setAcademicYear] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const handleVerify = async () => {
    if (!studentId) {
      setError('Choose a student first.')
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      const result = await verifyElectiveCompletion({ studentId, subject, academicYearLabel: academicYear })
      const student = students.find((item) => item.id === result.studentId)
      setMessage(`${student?.name ?? 'Student'} is now ${result.badge}.`)
      setStudentId('')
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="elective-verify" aria-label="Verify completed elective">
      <h3>Verify completed elective</h3>
      <p className="elective-hint">Mark a student as having completed {subject}. Their review unlocks at once.</p>
      {error && <p className="error-message" role="alert">{error}</p>}
      {message && <p className="elective-success" role="status">{message}</p>}
      <form
        className="elective-form"
        onSubmit={(event) => {
          event.preventDefault()
          void handleVerify()
        }}
      >
        <label className="elective-field">
          <span>Student</span>
          <select onChange={(event) => setStudentId(event.target.value)} value={studentId}>
            <option value="">Choose a student…</option>
            {students.map((student) => (
              <option key={student.id} value={student.id}>
                {student.name} ({student.group})
              </option>
            ))}
          </select>
        </label>
        <label className="elective-field">
          <span>Academic year (optional)</span>
          <input maxLength={20} onChange={(event) => setAcademicYear(event.target.value)} placeholder="2026-2027" type="text" value={academicYear} />
        </label>
        <button className="primary-button" disabled={busy || !studentId} type="submit">
          Verify completion
        </button>
      </form>
    </section>
  )
}
