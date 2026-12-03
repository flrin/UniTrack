import { useState } from 'react'
import { awardBonusPoints } from '../services/bonusPointService'
import type { RosterStudent } from '../types/roster'
import { PRESET_POINTS, formatSignedPoints, rosterActivityLabel } from '../utils/bonusPoints'
import BonusPointPopover from './BonusPointPopover'
import './StudentRoster.css'
import './BonusPoints.css'

interface Props {
  students: RosterStudent[]
  /** The class being taught; quick awards and the popover write to it. */
  classId: string
  onOverride?: (studentId: string) => void
  /** Called after a points change so the roster and totals reload. */
  onChanged?: () => void
}

interface Feedback {
  tone: 'ok' | 'error'
  text: string
}

const PRESET_LABELS: Record<number, string> = { 0.25: '+0.25', 0.5: '+0.5', 1: '+1.0' }

function StudentRoster({ students, classId, onOverride, onChanged }: Props) {
  const [pendingId, setPendingId] = useState<string | null>(null)
  const [feedback, setFeedback] = useState<Feedback | null>(null)
  const [customFor, setCustomFor] = useState<RosterStudent | null>(null)

  const handleQuickAward = async (student: RosterStudent, points: number) => {
    if (pendingId) return
    setPendingId(student.id)
    setFeedback(null)
    try {
      await awardBonusPoints({ class_id: classId, student_id: student.id, points })
      setFeedback({ tone: 'ok', text: `${formatSignedPoints(points)} pts for ${student.name}` })
      onChanged?.()
    } catch (error) {
      setFeedback({ tone: 'error', text: error instanceof Error ? error.message : String(error) })
    } finally {
      setPendingId(null)
    }
  }

  return (
    <>
      <div className="roster">
        <table>
          <thead>
            <tr>
              <th>Name</th>
              <th>Group</th>
              <th>Status</th>
              <th>Activity</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {students.map((student) => (
              <tr key={student.id}>
                <td>{student.name}</td>
                <td>{student.group}</td>
                <td>
                  <span
                    className={
                      student.status === 'Present'
                        ? 'badge present'
                        : student.status === 'Pending'
                        ? 'badge pending'
                        : 'badge left'
                    }
                  >
                    {student.status}
                  </span>
                  {student.is_visitor && (
                    <span
                      className="badge"
                      style={{
                        marginLeft: 6,
                        fontSize: 11,
                        background: '#e0f2fe',
                        color: '#0369a1',
                      }}
                    >
                      Visitor
                    </span>
                  )}
                  {student.override && (
                    <span
                      className="badge"
                      style={{
                        marginLeft: 6,
                        fontSize: 11,
                        background: '#e2e8f0',
                        color: '#334155',
                      }}
                    >
                      Overridden
                    </span>
                  )}
                </td>
                <td className="activity-cell">
                  {rosterActivityLabel(student.subject_activity_total ?? 0, student.session_bonus_points ?? 0)}
                </td>
                <td>
                  {PRESET_POINTS.map((points) => (
                    <button
                      key={points}
                      type="button"
                      className="bonus-pill"
                      disabled={pendingId !== null}
                      onClick={() => handleQuickAward(student, points)}
                      aria-label={`Award ${PRESET_LABELS[points]} points to ${student.name}`}
                    >
                      {PRESET_LABELS[points]}
                    </button>
                  ))}
                  <button
                    type="button"
                    className="bonus-custom"
                    onClick={() => setCustomFor(student)}
                    aria-label={`Custom points for ${student.name}`}
                  >
                    + Custom / −
                  </button>
                  <button
                    type="button"
                    onClick={() => onOverride?.(student.id)}
                  >
                    Manual Override
                  </button>
                </td>
              </tr>
            ))}
            {students.length === 0 && (
              <tr>
                <td
                  colSpan={5}
                  style={{ textAlign: 'center', padding: '16px', color: '#64748b' }}
                >
                  No students enrolled in this class.
                </td>
              </tr>
            )}
          </tbody>
        </table>
        {feedback && (
          <p
            className={feedback.tone === 'error' ? 'bonus-feedback bonus-feedback--error' : 'bonus-feedback'}
            role={feedback.tone === 'error' ? 'alert' : 'status'}
          >
            {feedback.text}
          </p>
        )}
      </div>
      {customFor && (
        <BonusPointPopover
          classId={classId}
          student={customFor}
          onClose={() => setCustomFor(null)}
          onChanged={() => onChanged?.()}
        />
      )}
    </>
  )
}

export default StudentRoster
