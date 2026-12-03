import { useRef, useState } from 'react'
import { saveLabMilestones } from '../services/labMatrixService'
import type { LabMilestone, LabMilestoneDraft, LabMilestonesUpdate } from '../types/labMatrix'
import { MAX_DUE_WEEK, MAX_LAB_POINTS, MAX_MILESTONES, parseOptionalNumber, validateMilestoneDrafts } from '../utils/labMatrix'

interface Props {
  subject: string
  groupScope: string
  milestones: LabMilestone[]
  onCancel: () => void
  onSaved: (result: LabMilestonesUpdate) => void
}

interface EditableRow {
  /** React key; existing rows reuse the milestone id. */
  key: string
  id?: string
  title: string
  maxPointsText: string
  dueWeekText: string
  penaltyText: string
  capText: string
}

function rowFromMilestone(milestone: LabMilestone): EditableRow {
  return {
    key: milestone.id,
    id: milestone.id,
    title: milestone.title,
    maxPointsText: String(milestone.max_points),
    dueWeekText: milestone.due_week !== null ? String(milestone.due_week) : '',
    penaltyText: String(milestone.penalty_per_week),
    capText: milestone.max_penalty !== null ? String(milestone.max_penalty) : '',
  }
}

function toDraft(row: EditableRow): LabMilestoneDraft {
  const dueWeek = parseOptionalNumber(row.dueWeekText)
  const maxPenalty = parseOptionalNumber(row.capText)
  return {
    ...(row.id ? { id: row.id } : {}),
    title: row.title,
    max_points: parseOptionalNumber(row.maxPointsText) ?? Number.NaN,
    due_week: dueWeek,
    penalty_per_week: parseOptionalNumber(row.penaltyText) ?? Number.NaN,
    max_penalty: maxPenalty,
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Adds, renames, reorders, and removes the matrix columns for one subject and group. */
export default function LabMilestoneEditor({ subject, groupScope, milestones, onCancel, onSaved }: Props) {
  const [rows, setRows] = useState<EditableRow[]>(() => milestones.map(rowFromMilestone))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const nextKey = useRef(0)

  const patchRow = (key: string, patch: Partial<EditableRow>) => {
    setRows((prev) => prev.map((row) => (row.key === key ? { ...row, ...patch } : row)))
  }

  const removeRow = (key: string) => {
    setRows((prev) => prev.filter((row) => row.key !== key))
  }

  const addRow = () => {
    nextKey.current += 1
    const key = `new-${nextKey.current}`
    setRows((prev) => [
      ...prev,
      {
        key,
        title: `Lab ${prev.length + 1}`,
        maxPointsText: '10',
        dueWeekText: '',
        penaltyText: '1',
        capText: '',
      },
    ])
  }

  const handleSave = async () => {
    const drafts = rows.map(toDraft)
    const check = validateMilestoneDrafts(drafts)
    if (!check.ok) {
      setError(check.error)
      return
    }
    setBusy(true)
    setError(null)
    try {
      onSaved(await saveLabMilestones(subject, groupScope, drafts))
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="lab-milestone-editor" role="region" aria-label="Configure milestones">
      <p className="intro">
        Changing a due week or a penalty recalculates the automatic penalties. Manual penalties and waivers are kept.
        A lab with grades cannot be removed.
      </p>
      <div className="lab-milestone-table">
        <div className="lab-milestone-head" aria-hidden="true">
          <span>Title</span>
          <span>Max</span>
          <span>Due week</span>
          <span>Penalty / wk</span>
          <span>Cap</span>
          <span />
        </div>
        {rows.map((row) => (
          <div className="lab-milestone-row" key={row.key}>
            <input
              type="text"
              maxLength={80}
              aria-label="Title"
              value={row.title}
              onChange={(event) => patchRow(row.key, { title: event.target.value })}
            />
            <input
              type="number"
              min={0.25}
              max={MAX_LAB_POINTS}
              step={0.25}
              aria-label="Maximum points"
              value={row.maxPointsText}
              onChange={(event) => patchRow(row.key, { maxPointsText: event.target.value })}
            />
            <input
              type="number"
              min={1}
              max={MAX_DUE_WEEK}
              step={1}
              aria-label="Due week"
              placeholder="none"
              value={row.dueWeekText}
              onChange={(event) => patchRow(row.key, { dueWeekText: event.target.value })}
            />
            <input
              type="number"
              min={0}
              step={0.25}
              aria-label="Penalty per week"
              value={row.penaltyText}
              onChange={(event) => patchRow(row.key, { penaltyText: event.target.value })}
            />
            <input
              type="number"
              min={0}
              step={0.25}
              aria-label="Penalty cap"
              placeholder="no cap"
              value={row.capText}
              onChange={(event) => patchRow(row.key, { capText: event.target.value })}
            />
            <button
              type="button"
              className="bonus-btn bonus-btn--ghost"
              aria-label={`Remove ${row.title}`}
              onClick={() => removeRow(row.key)}
            >
              Remove
            </button>
          </div>
        ))}
      </div>
      {error && (
        <p className="bonus-error" role="alert">
          {error}
        </p>
      )}
      <div className="lab-editor-actions">
        <button type="button" className="bonus-btn bonus-btn--ghost" onClick={addRow} disabled={rows.length >= MAX_MILESTONES}>
          Add milestone
        </button>
        <button type="button" className="bonus-btn" onClick={handleSave} disabled={busy}>
          Save milestones
        </button>
        <button type="button" className="bonus-btn bonus-btn--ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </div>
  )
}
