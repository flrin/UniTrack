import { useEffect, useRef, useState } from 'react'
import { getLabMatrix } from '../services/labMatrixService'
import type { LabMatrix, LabMatrixScope, LabMatrixRow, LabMilestonesUpdate } from '../types/labMatrix'
import { formatLabNumber, gradeCellLabel, labCellTone, scopeKey } from '../utils/labMatrix'
import LabGradeEditor from './LabGradeEditor'
import LabMilestoneEditor from './LabMilestoneEditor'
import './LabMatrix.css'

interface Props {
  scopes: LabMatrixScope[]
  /** Bump to reload the matrix, for example after a points change elsewhere. */
  refreshKey?: number
  onChanged?: () => void
}

interface CellRef {
  studentId: string
  milestoneId: string
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function milestoneNotice(result: LabMilestonesUpdate): string {
  const parts = ['Milestones saved.']
  if (result.recalculated > 0) parts.push(`Recalculated ${result.recalculated} automatic penalt${result.recalculated === 1 ? 'y' : 'ies'}.`)
  if (result.skipped_manual > 0) parts.push(`Kept ${result.skipped_manual} manual.`)
  if (result.skipped_waived > 0) parts.push(`Kept ${result.skipped_waived} waived.`)
  return parts.join(' ')
}

/** Teacher's lab matrix for one subject and group: students down, milestones across. */
export default function LabMatrixGrid({ scopes, refreshKey = 0, onChanged }: Props) {
  const [selectedKey, setSelectedKey] = useState('')
  const [reloadKey, setReloadKey] = useState(0)
  const [matrix, setMatrix] = useState<LabMatrix | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [cell, setCell] = useState<CellRef | null>(null)
  const [configuring, setConfiguring] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  const activeScope = scopes.find((scope) => scopeKey(scope) === selectedKey) ?? scopes[0] ?? null
  const activeKey = activeScope ? scopeKey(activeScope) : ''

  // The effect reads the scope from a ref, so a new `scopes` array on every parent render cannot refetch.
  const scopeRef = useRef<LabMatrixScope | null>(activeScope)
  scopeRef.current = activeScope

  useEffect(() => {
    const scope = scopeRef.current
    if (!scope) {
      setMatrix(null)
      return
    }
    const controller = new AbortController()
    setLoading(true)
    getLabMatrix(scope.subject, scope.group, { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return
        setMatrix(data)
        setError(null)
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return
        setError(errorText(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => {
      controller.abort()
    }
  }, [activeKey, reloadKey, refreshKey])

  if (scopes.length === 0) {
    return (
      <section className="dashboard-card lab-card" style={{ marginTop: 24 }}>
        <h2>Lab milestones</h2>
        <p className="schedule-empty">Lab milestones appear here once you teach a class.</p>
      </section>
    )
  }

  const selectedRow: LabMatrixRow | undefined = matrix?.rows.find((row) => row.student_id === cell?.studentId)
  const selectedMilestone = matrix?.milestones.find((milestone) => milestone.id === cell?.milestoneId)
  const selectedGrade =
    selectedRow && cell ? (selectedRow.grades_by_milestone[cell.milestoneId] ?? null) : null

  const handleScopeChange = (value: string) => {
    setSelectedKey(value)
    setCell(null)
    setConfiguring(false)
    setNotice(null)
  }

  const handleGradeSaved = () => {
    setCell(null)
    setReloadKey((prev) => prev + 1)
    onChanged?.()
  }

  const handleMilestonesSaved = (result: LabMilestonesUpdate) => {
    setConfiguring(false)
    setCell(null)
    setNotice(milestoneNotice(result))
    setReloadKey((prev) => prev + 1)
    onChanged?.()
  }

  return (
    <section className="dashboard-card lab-card" style={{ marginTop: 24 }}>
      <h2>Lab milestones</h2>
      <p className="intro">
        Click a cell to grade it. A late submission loses points by due week. A waiver or a manual penalty overrides the rule.
      </p>

      <div className="lab-toolbar">
        <label>
          Subject and group
          <select value={activeKey} onChange={(event) => handleScopeChange(event.target.value)}>
            {scopes.map((scope) => (
              <option key={scopeKey(scope)} value={scopeKey(scope)}>
                {scope.subject} · {scope.group}
              </option>
            ))}
          </select>
        </label>
        <button
          type="button"
          className="secondary-button"
          disabled={!matrix}
          onClick={() => {
            setConfiguring((prev) => !prev)
            setCell(null)
          }}
        >
          {configuring ? 'Close milestones' : 'Configure milestones'}
        </button>
        {matrix?.current_teaching_week != null && (
          <span className="lab-week">Teaching week {matrix.current_teaching_week}</span>
        )}
      </div>

      {notice && (
        <p className="bonus-feedback" role="status">
          {notice}
        </p>
      )}
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {loading && !matrix && <p className="schedule-empty">Loading the lab matrix…</p>}

      {configuring && matrix && activeScope && (
        <LabMilestoneEditor
          groupScope={activeScope.group}
          milestones={matrix.milestones}
          onCancel={() => setConfiguring(false)}
          onSaved={handleMilestonesSaved}
          subject={activeScope.subject}
        />
      )}

      {matrix && (
        <LabMatrixTable
          matrix={matrix}
          onSelect={(studentId, milestoneId) => setCell({ studentId, milestoneId })}
          selected={cell}
        />
      )}

      {matrix && cell && selectedRow && selectedMilestone && (
        <LabGradeEditor
          currentWeek={matrix.current_teaching_week}
          grade={selectedGrade}
          key={`${cell.studentId}-${cell.milestoneId}`}
          milestone={selectedMilestone}
          onCancel={() => setCell(null)}
          onSaved={handleGradeSaved}
          student={selectedRow}
        />
      )}
    </section>
  )
}

interface TableProps {
  matrix: LabMatrix
  selected: CellRef | null
  onSelect?: (studentId: string, milestoneId: string) => void
}

/** The spreadsheet itself: a sticky student column, one column per milestone, and a total. */
export function LabMatrixTable({ matrix, selected, onSelect }: TableProps) {
  if (matrix.milestones.length === 0) {
    return <p className="schedule-empty">No milestones yet. Use Configure milestones to add the labs.</p>
  }
  if (matrix.rows.length === 0) {
    return <p className="schedule-empty">No students in this group yet.</p>
  }

  return (
    <div className="lab-matrix-wrap">
      <table className="lab-matrix">
        <thead>
          <tr>
            <th className="lab-sticky" scope="col">
              Student
            </th>
            {matrix.milestones.map((milestone) => (
              <th key={milestone.id} scope="col">
                <span className="lab-milestone-title">{milestone.title}</span>
                <span className="lab-due">
                  {milestone.due_week !== null ? `due wk ${milestone.due_week}` : 'no due week'} ·{' '}
                  {formatLabNumber(milestone.max_points)} pts
                </span>
              </th>
            ))}
            <th scope="col">Total</th>
          </tr>
        </thead>
        <tbody>
          {matrix.rows.map((row) => (
            <tr key={row.student_id}>
              <th className="lab-sticky" scope="row">
                <span className="lab-name">{row.student_name}</span>
                <span className="lab-group">{row.group}</span>
              </th>
              {matrix.milestones.map((milestone) => {
                const grade = row.grades_by_milestone[milestone.id]
                const isSelected = selected?.studentId === row.student_id && selected.milestoneId === milestone.id
                const label = gradeCellLabel(grade, milestone.max_points)
                return (
                  <td key={milestone.id}>
                    <button
                      type="button"
                      className={`lab-cell lab-cell--${labCellTone(grade)}${isSelected ? ' is-selected' : ''}`}
                      aria-label={`${row.student_name}, ${milestone.title}: ${label}`}
                      onClick={() => onSelect?.(row.student_id, milestone.id)}
                    >
                      {label}
                    </button>
                  </td>
                )
              })}
              <td className="lab-total">
                {formatLabNumber(row.total_score)} / {formatLabNumber(row.max_possible_score)}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
