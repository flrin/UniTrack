import { useEffect, useState, type FormEvent } from 'react'
import { createExam, deleteExam, listTeacherExams, updateExam } from '../services/examService'
import { confirmAction } from '../platform/dialogs'
import { getAllClassrooms } from '../services/roomService'
import type { ExamDraft, ExamItem, SeatSplit } from '../types/exam'
import type { ClassroomItem } from '../types/rooms'
import {
  EXAM_NOTE_MAX,
  EXAM_TYPES,
  MAX_SEAT_SPLITS,
  SEAT_LABEL_MAX,
  addSeatSplitRow,
  draftFromExam,
  emptyExamDraft,
  examBadgeTone,
  formatExamWindow,
  removeSeatSplitRow,
  updateSeatSplitRow,
  validateExamDraft,
} from '../utils/exams'
import './TeacherExamManager.css'

interface Props {
  /** The subjects this teacher teaches. The server rejects any other subject. */
  subjects: string[]
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Teachers publish exams, colocvii, and retakes with room splits. Exams never touch attendance. */
export default function TeacherExamManager({ subjects }: Props) {
  const [exams, setExams] = useState<ExamItem[]>([])
  const [rooms, setRooms] = useState<ClassroomItem[]>([])
  const [draft, setDraft] = useState<ExamDraft>(emptyExamDraft)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([listTeacherExams({ signal: controller.signal }), getAllClassrooms({ signal: controller.signal })])
      .then(([examList, roomList]) => {
        setExams(examList)
        setRooms(roomList)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorText(err))
      })
    return () => controller.abort()
  }, [])

  const subjectChoices = Array.from(new Set([...subjects, draft.subject].filter((item) => item !== '')))

  const update = (patch: Partial<ExamDraft>) => setDraft((current) => ({ ...current, ...patch }))
  const updateSplit = (index: number, patch: Partial<SeatSplit>) =>
    setDraft((current) => ({ ...current, seatSplits: updateSeatSplitRow(current.seatSplits, index, patch) }))
  const addSplit = () => setDraft((current) => ({ ...current, seatSplits: addSeatSplitRow(current.seatSplits) }))
  const removeSplit = (index: number) =>
    setDraft((current) => ({ ...current, seatSplits: removeSeatSplitRow(current.seatSplits, index) }))

  const resetForm = () => {
    setEditingId(null)
    setDraft(emptyExamDraft())
  }

  const startEdit = (exam: ExamItem) => {
    setEditingId(exam.id)
    setDraft(draftFromExam(exam))
    setError(null)
    setMessage(null)
  }

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const problem = validateExamDraft(draft)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      if (editingId) {
        await updateExam(editingId, draft)
        setMessage('Exam updated.')
      } else {
        await createExam(draft)
        setMessage('Exam published.')
      }
      setExams(await listTeacherExams())
      resetForm()
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (exam: ExamItem) => {
    if (!(await confirmAction(`Delete the ${exam.examType} for ${exam.subject}? Students lose it straight away.`))) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await deleteExam(exam.id)
      setExams((current) => current.filter((item) => item.id !== exam.id))
      if (editingId === exam.id) resetForm()
      setMessage('Exam deleted.')
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (loadError) return <p className="error-message" role="alert">{loadError}</p>

  return (
    <section className="exam-manager" aria-label="Exams and retakes">
      {message && <p className="exam-success" role="status">{message}</p>}
      {error && <p className="error-message" role="alert">{error}</p>}

      <form className="exam-form" onSubmit={(event) => void handleSubmit(event)}>
        <h3>{editingId ? 'Edit exam' : 'Publish an exam'}</h3>
        {subjectChoices.length === 0 && <p className="exam-hint">You have no subjects to publish an exam for.</p>}
        <div className="exam-form-grid">
          <label className="exam-field">
            <span>Subject</span>
            <select onChange={(event) => update({ subject: event.target.value })} value={draft.subject}>
              <option value="">Choose a subject…</option>
              {subjectChoices.map((subject) => (
                <option key={subject} value={subject}>
                  {subject}
                </option>
              ))}
            </select>
          </label>
          <label className="exam-field">
            <span>Type</span>
            <select
              onChange={(event) => update({ examType: event.target.value as ExamDraft['examType'] })}
              value={draft.examType}
            >
              {EXAM_TYPES.map((type) => (
                <option key={type} value={type}>
                  {type}
                </option>
              ))}
            </select>
          </label>
          <label className="exam-field">
            <span>Target scope</span>
            <input
              maxLength={32}
              onChange={(event) => update({ targetScope: event.target.value })}
              placeholder="933, 933/1, 931-932, IE3, optional, retake_pool"
              type="text"
              value={draft.targetScope}
            />
          </label>
          <label className="exam-field">
            <span>Date</span>
            <input onChange={(event) => update({ date: event.target.value })} type="date" value={draft.date} />
          </label>
          <label className="exam-field">
            <span>Start</span>
            <input onChange={(event) => update({ startTime: event.target.value })} type="time" value={draft.startTime} />
          </label>
          <label className="exam-field">
            <span>End</span>
            <input onChange={(event) => update({ endTime: event.target.value })} type="time" value={draft.endTime} />
          </label>
          <label className="exam-field">
            <span>Primary room</span>
            <select onChange={(event) => update({ primaryRoom: event.target.value })} value={draft.primaryRoom}>
              <option value="">Choose a room…</option>
              {rooms.map((room) => (
                <option key={room.room_code} value={room.room_code}>
                  {room.room_code} · {room.building_name}
                </option>
              ))}
            </select>
          </label>
        </div>

        <fieldset className="exam-splits-builder">
          <legend>Seat splits</legend>
          {draft.seatSplits.map((split, index) => (
            <div className="exam-split-row" key={index}>
              <input
                aria-label={`Split ${index + 1} students`}
                maxLength={SEAT_LABEL_MAX}
                onChange={(event) => updateSplit(index, { label: event.target.value })}
                placeholder="931-932 (A-M)"
                type="text"
                value={split.label}
              />
              <select
                aria-label={`Split ${index + 1} room`}
                onChange={(event) => updateSplit(index, { room: event.target.value })}
                value={split.room}
              >
                <option value="">Room…</option>
                {rooms.map((room) => (
                  <option key={room.room_code} value={room.room_code}>
                    {room.room_code}
                  </option>
                ))}
              </select>
              <button className="link-button" onClick={() => removeSplit(index)} type="button">
                Remove
              </button>
            </div>
          ))}
          <button
            className="secondary-button"
            disabled={draft.seatSplits.length >= MAX_SEAT_SPLITS}
            onClick={addSplit}
            type="button"
          >
            + Add split row
          </button>
        </fieldset>

        <label className="exam-field">
          <span>Notes for students (optional)</span>
          <textarea
            maxLength={EXAM_NOTE_MAX}
            onChange={(event) => update({ seatSplitNote: event.target.value })}
            rows={2}
            value={draft.seatSplitNote}
          />
        </label>

        <div className="exam-form-actions">
          <button className="primary-button" disabled={busy} type="submit">
            {editingId ? 'Save changes' : 'Publish exam'}
          </button>
          {editingId && (
            <button className="secondary-button" onClick={resetForm} type="button">
              Cancel edit
            </button>
          )}
        </div>
      </form>

      <h3>Upcoming exams</h3>
      {exams.length === 0 ? (
        <p className="exam-hint">No exams published yet.</p>
      ) : (
        <ul className="exam-manage-list">
          {exams.map((exam) => (
            <li className="exam-manage-item" key={exam.id}>
              <div className="exam-manage-head">
                <strong>{exam.subject}</strong>
                <span className={`exam-badge is-${examBadgeTone(exam.examType)}`}>{exam.examType}</span>
              </div>
              <p className="exam-hint">
                {formatExamWindow(exam.startTime, exam.endTime)} · {exam.primaryRoom} · {exam.targetScope}
              </p>
              <div className="exam-manage-actions">
                <button className="link-button" disabled={busy} onClick={() => startEdit(exam)} type="button">
                  Edit
                </button>
                <button className="link-button is-danger" disabled={busy} onClick={() => void handleDelete(exam)} type="button">
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
