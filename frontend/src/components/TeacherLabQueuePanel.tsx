import { useEffect, useState } from 'react'
import { useWebSocket } from '../hooks/useWebSocket'
import { getLabMatrix } from '../services/labMatrixService'
import {
  callNextStudent,
  completeQueueTicket,
  deferQueueTicket,
  getLabQueue,
  openQueueAttachment,
} from '../services/labQueueService'
import type { LabMilestone, LabGradeStatus } from '../types/labMatrix'
import type { LabQueueSnapshot, QueueGradeDraft, QueueTicket } from '../types/labQueue'
import {
  gradeFromDraft,
  ticketDisplayName,
  truncateNote,
  validateQueueGradeDraft,
} from '../utils/labQueue'
import { GRADE_STATUS_OPTIONS } from '../utils/labMatrix'
import './LabQueue.css'

interface Props {
  classId: string
  subject: string
  group: string
}

function emptyDraft(ticket: QueueTicket | null, milestones: LabMilestone[]): QueueGradeDraft {
  const status: LabGradeStatus = 'completed'
  return {
    milestoneId: ticket?.milestoneId ?? milestones[0]?.id ?? null,
    status,
    rawScore: null,
    penaltyWaived: false,
    manualPenalty: null,
    feedback: '',
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Teacher side of the lab demo queue: the student being graded, the grade form, and the waiting list. */
export default function TeacherLabQueuePanel({ classId, subject, group }: Props) {
  const [snapshot, setSnapshot] = useState<LabQueueSnapshot | null>(null)
  const [milestones, setMilestones] = useState<LabMilestone[]>([])
  const [draftTicketId, setDraftTicketId] = useState<string | null>(null)
  const [draft, setDraft] = useState<QueueGradeDraft>(() => emptyDraft(null, []))
  const [reloadTick, setReloadTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const currentId = snapshot?.currentGrading?.id ?? null

  // Live updates: every queue.updated event for this class reloads the snapshot.
  useWebSocket(`/ws/session/${classId}`, (event) => {
    if (event.type === 'queue.updated') setReloadTick((tick) => tick + 1)
  })

  useEffect(() => {
    const controller = new AbortController()
    getLabQueue(classId, { signal: controller.signal })
      .then((next) => {
        if (controller.signal.aborted) return
        setSnapshot(next)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [classId, reloadTick])

  useEffect(() => {
    const controller = new AbortController()
    getLabMatrix(subject, group, { signal: controller.signal })
      .then((matrix) => {
        if (!controller.signal.aborted) setMilestones(matrix.milestones)
      })
      .catch(() => {
        // Grading without the matrix is still possible from the lab matrix panel.
      })
    return () => controller.abort()
  }, [subject, group])

  const current = snapshot?.currentGrading ?? null
  const waiting = snapshot?.waiting ?? []

  // A new student being graded starts with a fresh grade form. Reset during render (not in an effect), so a
  // refresh of the same ticket keeps what the teacher has typed.
  if (currentId !== draftTicketId) {
    setDraftTicketId(currentId)
    setDraft(emptyDraft(current, milestones))
  }

  const maxPoints = milestones.find((m) => m.id === draft.milestoneId)?.max_points

  const run = async (action: () => Promise<LabQueueSnapshot>, validateGrade: boolean) => {
    if (validateGrade) {
      const problem = validateQueueGradeDraft(draft, maxPoints)
      if (problem) {
        setError(problem)
        return
      }
    }
    setBusy(true)
    setError(null)
    try {
      setSnapshot(await action())
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  // The grade form only applies to the student being graded. Calling the next student never sends one.
  const grade = current ? gradeFromDraft(draft) : null

  const handleCallNext = () => run(() => callNextStudent(classId, grade), grade !== null)

  const handleFinish = () => {
    if (!current) return
    void run(() => completeQueueTicket(current.id, grade), grade !== null)
  }

  const handleDefer = () => {
    if (!current) return
    void run(() => deferQueueTicket(current.id), false)
  }

  return (
    <div className="lab-queue-panel teacher-queue">
      <div className="lab-queue-header">
        <span className="lab-queue-count">
          {waiting.length} waiting
          {snapshot && snapshot.avgMinutesPerStudent > 0 && ` · about ${snapshot.avgMinutesPerStudent} min per student`}
        </span>
      </div>

      {error && <p className="error-message" role="alert">{error}</p>}

      {current ? (
        <section className="lab-queue-now-card" aria-label="Now grading">
          <h3>Now grading</h3>
          <p className="lab-queue-now-name">
            {ticketDisplayName(current)}
            {current.studentGroup && <span className="lab-queue-hint"> · {current.studentGroup}</span>}
          </p>
          {current.note && <p className="lab-queue-note">{current.note}</p>}
          <div className="lab-queue-meta">
            {current.milestoneTitle && <span>Milestone: {current.milestoneTitle}</span>}
            {current.attachmentFileId && (
              <button
                className="secondary-button"
                onClick={() => void openQueueAttachment(current.attachmentFileId as string).catch((err: unknown) => setError(errorText(err)))}
                type="button"
              >
                Open attachment
              </button>
            )}
          </div>

          <div className="lab-queue-grade">
            <label>
              <span>Milestone</span>
              <select
                onChange={(event) => setDraft({ ...draft, milestoneId: event.target.value || null })}
                value={draft.milestoneId ?? ''}
              >
                <option value="">Not graded</option>
                {milestones.map((milestone) => (
                  <option key={milestone.id} value={milestone.id}>
                    {milestone.title} (max {milestone.max_points})
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Status</span>
              <select
                onChange={(event) => setDraft({ ...draft, status: event.target.value as LabGradeStatus })}
                value={draft.status}
              >
                {GRADE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              <span>Raw score</span>
              <input
                inputMode="decimal"
                max={maxPoints}
                min={0}
                onChange={(event) =>
                  setDraft({ ...draft, rawScore: event.target.value === '' ? null : Number(event.target.value) })
                }
                type="number"
                value={draft.rawScore ?? ''}
              />
            </label>
            <label className="lab-checkbox">
              <input
                checked={draft.penaltyWaived}
                onChange={(event) => setDraft({ ...draft, penaltyWaived: event.target.checked })}
                type="checkbox"
              />
              <span>Waive late penalty</span>
            </label>
            <label className="lab-queue-feedback">
              <span>Feedback</span>
              <input
                maxLength={500}
                onChange={(event) => setDraft({ ...draft, feedback: event.target.value })}
                type="text"
                value={draft.feedback}
              />
            </label>
          </div>
          <p className="lab-queue-hint">
            {grade
              ? 'Written to the lab matrix when you continue.'
              : 'Choose a milestone and a raw score (or waive the penalty) to write this grade. Otherwise it is skipped.'}
          </p>

          <div className="lab-queue-actions">
            <button className="primary-button" disabled={busy} onClick={handleCallNext} type="button">
              Complete &amp; call next
            </button>
            <button className="secondary-button" disabled={busy} onClick={handleFinish} type="button">
              Finish (no next)
            </button>
            <button className="secondary-button" disabled={busy} onClick={handleDefer} type="button">
              Cannot go now → send to back
            </button>
          </div>
        </section>
      ) : (
        <div className="lab-queue-actions">
          <p className="schedule-empty">No one is being graded right now.</p>
          <button
            className="primary-button"
            disabled={busy || waiting.length === 0}
            onClick={handleCallNext}
            type="button"
          >
            Call next student
          </button>
        </div>
      )}

      <section aria-label="Waiting students" className="lab-queue-waiting">
        <h3>Waiting</h3>
        {waiting.length === 0 ? (
          <p className="schedule-empty">The queue is empty.</p>
        ) : (
          <ol className="lab-queue-list">
            {waiting.map((ticket) => (
              <li key={ticket.id}>
                <strong>#{ticket.queuePosition}</strong> {ticketDisplayName(ticket)}
                {ticket.studentGroup && <span className="lab-queue-hint"> · {ticket.studentGroup}</span>}
                {ticket.note && <span className="lab-queue-note"> — {truncateNote(ticket.note)}</span>}
                {ticket.attachmentFileId && <span className="lab-queue-badge">File</span>}
                {ticket.deferredCount > 0 && <span className="lab-queue-badge">Sent back ×{ticket.deferredCount}</span>}
              </li>
            ))}
          </ol>
        )}
      </section>

      {snapshot && snapshot.recentDone.length > 0 && (
        <p className="lab-queue-hint">
          Finished: {snapshot.recentDone.map((ticket) => ticketDisplayName(ticket)).join(', ')}
        </p>
      )}
    </div>
  )
}
