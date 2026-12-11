import { useEffect, useState, type FormEvent } from 'react'
import { awardBonusPoints, getBonusPointLog, voidBonusPoint } from '../services/bonusPointService'
import type { BonusPointEntry } from '../types/bonusPoints'
import type { RosterStudent } from '../types/roster'
import {
  MAX_POINTS,
  MAX_REASON_LENGTH,
  classTypeLabel,
  formatSignedPoints,
  validateAwardDraft,
} from '../utils/bonusPoints'
import { formatSessionDate } from '../utils/resources'
import './BonusPoints.css'

interface Props {
  classId: string
  student: RosterStudent
  onClose: () => void
  /** Called after an award or void so the roster and totals reload. */
  onChanged: () => void
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Custom award or removal for one student, plus this class's recent entries with Void. */
export default function BonusPointPopover({ classId, student, onClose, onChanged }: Props) {
  const [pointsText, setPointsText] = useState('')
  const [reason, setReason] = useState('')
  const [formError, setFormError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [entries, setEntries] = useState<BonusPointEntry[]>([])
  const [logError, setLogError] = useState<string | null>(null)
  const [loadingLog, setLoadingLog] = useState(true)
  const [reloadKey, setReloadKey] = useState(0)

  useEffect(() => {
    let active = true
    setLoadingLog(true)
    getBonusPointLog({ class_id: classId, student_id: student.id })
      .then((items) => {
        if (!active) return
        setEntries(items)
        setLogError(null)
      })
      .catch((error: unknown) => {
        if (active) setLogError(errorText(error))
      })
      .finally(() => {
        if (active) setLoadingLog(false)
      })
    return () => {
      active = false
    }
  }, [classId, student.id, reloadKey])

  const pointsValue = Number(pointsText.replace(',', '.'))
  const isRemoval = pointsText.trim() !== '' && Number.isFinite(pointsValue) && pointsValue < 0

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const draft = validateAwardDraft(pointsText, reason)
    if (!draft.ok) {
      setFormError(draft.error)
      return
    }
    setBusy(true)
    setFormError(null)
    try {
      await awardBonusPoints({
        class_id: classId,
        student_id: student.id,
        points: draft.points,
        reason: draft.reason ?? undefined,
      })
      setPointsText('')
      setReason('')
      setReloadKey((prev) => prev + 1)
      onChanged()
    } catch (error) {
      setFormError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  const handleVoid = async (entry: BonusPointEntry) => {
    setBusy(true)
    setLogError(null)
    try {
      await voidBonusPoint(entry.id)
      setReloadKey((prev) => prev + 1)
      onChanged()
    } catch (error) {
      setLogError(errorText(error))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="bonus-popover" role="dialog" aria-label={`Activity points for ${student.name}`}>
      <div className="bonus-popover-header">
        <strong>{student.name}</strong>
        <button type="button" className="bonus-btn bonus-btn--ghost" onClick={onClose}>
          Close
        </button>
      </div>

      <form className="bonus-popover-form" onSubmit={handleSubmit}>
        <label>
          Points
          <input
            type="number"
            inputMode="decimal"
            step="0.25"
            min={-MAX_POINTS}
            max={MAX_POINTS}
            value={pointsText}
            onChange={(event) => setPointsText(event.target.value)}
          />
        </label>
        <label>
          {isRemoval ? 'Reason (required)' : 'Note (optional)'}
          <input
            type="text"
            maxLength={MAX_REASON_LENGTH}
            placeholder="e.g. Solved exercise 3 on the board"
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          />
        </label>
        {formError && (
          <p className="bonus-error" role="alert">
            {formError}
          </p>
        )}
        <button type="submit" className="bonus-btn" disabled={busy}>
          Save points
        </button>
      </form>

      <h4>This class</h4>
      {loadingLog && <p className="schedule-empty">Loading entries…</p>}
      {logError && (
        <p className="bonus-error" role="alert">
          {logError}
        </p>
      )}
      {!loadingLog && !logError && entries.length === 0 && (
        <p className="schedule-empty">No activity points for this student in this class yet.</p>
      )}
      <ul className="bonus-log">
        {entries.map((entry) => (
          <li key={entry.id}>
            <span>{formatSessionDate(entry.session_date.slice(0, 10))}</span>
            <span>{classTypeLabel(entry.class_type)}</span>
            <span
              className={
                entry.is_voided
                  ? 'bonus-points bonus-voided'
                  : entry.points < 0
                  ? 'bonus-points bonus-points--negative'
                  : 'bonus-points'
              }
            >
              {formatSignedPoints(entry.points)}
            </span>
            <span className="bonus-reason">{entry.reason ?? ''}</span>
            {entry.is_voided ? (
              <span className="bonus-voided">Voided</span>
            ) : (
              <button
                type="button"
                className="bonus-btn bonus-btn--ghost"
                disabled={busy}
                onClick={() => handleVoid(entry)}
              >
                Void
              </button>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}
