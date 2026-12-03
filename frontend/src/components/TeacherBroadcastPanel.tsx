import { useEffect, useState } from 'react'
import {
  createTeacherBroadcast,
  deleteTeacherBroadcast,
  getTeacherBroadcasts,
} from '../services/broadcastService'
import { getAllClassrooms } from '../services/roomService'
import type { BroadcastItem } from '../types/broadcast'
import type { ClassroomItem } from '../types/rooms'
import type { TeacherClass } from '../types/teacher'
import {
  APPLY_CHECKBOX_LABELS,
  EMPTY_DRAFT,
  MAX_BROADCAST_MESSAGE_LENGTH,
  MAX_DELAY_MINUTES,
  MIN_DELAY_MINUTES,
  PRESET_LABELS,
  broadcastHeadline,
  broadcastTone,
  buildBroadcastBody,
  formatBroadcastTime,
  type BroadcastDraft,
  type BroadcastPreset,
} from '../utils/broadcasts'
import './Broadcasts.css'

const PRESETS: readonly BroadcastPreset[] = ['notice', 'room_change', 'delayed_start', 'cancelled']

const PRESET_HINTS: Record<BroadcastPreset, string> = {
  notice: 'Students see the message on their class card and get a browser notification.',
  room_change: 'Also updates the room on the schedule, the map, and room availability.',
  delayed_start: 'Shifts the start and end times. Attendance follows the new times.',
  cancelled: 'Removes the class from attendance and room availability while it is cancelled.',
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

export interface BroadcastPanelViewProps {
  /** null while loading. */
  broadcasts: BroadcastItem[] | null
  loadError: string | null
  rooms: ClassroomItem[]
  draft: BroadcastDraft
  busy: boolean
  formError: string | null
  status: string | null
  onDraftChange: (patch: Partial<BroadcastDraft>) => void
  onSubmit: () => void
  onDelete: (id: string) => void
}

/** Presentational composer and list. Container state lives in `TeacherBroadcastPanel`. */
export function BroadcastPanelView({
  broadcasts,
  loadError,
  rooms,
  draft,
  busy,
  formError,
  status,
  onDraftChange,
  onSubmit,
  onDelete,
}: BroadcastPanelViewProps) {
  return (
    <div className="broadcast-panel">
      <h2>Broadcast to students</h2>
      <p className="intro">Students in this class are notified right away.</p>

      <div className="broadcast-presets" role="group" aria-label="Broadcast type">
        {PRESETS.map((preset) => {
          const active = draft.preset === preset
          return (
            <button
              key={preset}
              aria-pressed={active}
              className={`broadcast-preset${active ? ' broadcast-preset--active' : ''}`}
              onClick={() => onDraftChange({ preset, applyToSchedule: false })}
              type="button"
            >
              {PRESET_LABELS[preset]}
            </button>
          )
        })}
      </div>
      <p className="broadcast-hint">{PRESET_HINTS[draft.preset]}</p>

      <form
        className="broadcast-form"
        onSubmit={(event) => {
          event.preventDefault()
          onSubmit()
        }}
      >
        <label className="broadcast-field">
          <span>Message</span>
          <textarea
            maxLength={MAX_BROADCAST_MESSAGE_LENGTH}
            onChange={(event) => onDraftChange({ message: event.target.value })}
            placeholder="e.g. Lab moves to DC504 today."
            rows={3}
            value={draft.message}
          />
        </label>

        {draft.preset !== 'notice' && (
          <label className="broadcast-checkbox">
            <input
              checked={draft.applyToSchedule}
              onChange={(event) => onDraftChange({ applyToSchedule: event.target.checked })}
              type="checkbox"
            />
            <span>{APPLY_CHECKBOX_LABELS[draft.preset]}</span>
          </label>
        )}

        {draft.preset === 'room_change' && draft.applyToSchedule && (
          <label className="broadcast-field">
            <span>New room</span>
            <select
              onChange={(event) => onDraftChange({ newRoom: event.target.value })}
              value={draft.newRoom}
            >
              <option value="">Choose a room</option>
              {rooms.map((room) => (
                <option key={room.room_code} value={room.room_code}>
                  {room.room_code} · {room.building_name}
                </option>
              ))}
            </select>
          </label>
        )}

        {draft.preset === 'delayed_start' && draft.applyToSchedule && (
          <label className="broadcast-field">
            <span>Delay (minutes)</span>
            <input
              inputMode="numeric"
              max={MAX_DELAY_MINUTES}
              min={MIN_DELAY_MINUTES}
              onChange={(event) => onDraftChange({ delayMinutes: event.target.value })}
              type="number"
              value={draft.delayMinutes}
            />
          </label>
        )}

        {formError && <p className="teams-panel-error" role="alert">{formError}</p>}
        {status && !formError && <p className="teams-panel-status" role="status">{status}</p>}

        <div>
          <button className="teams-primary-button" disabled={busy} type="submit">
            {busy ? 'Sending…' : 'Send broadcast'}
          </button>
        </div>
      </form>

      <h3 className="broadcast-subheading">Active broadcasts</h3>
      {loadError && <p className="teams-panel-error">{loadError}</p>}
      {broadcasts === null && !loadError && <p className="intro">Loading broadcasts…</p>}
      {broadcasts !== null && broadcasts.length === 0 && (
        <p className="intro">No active broadcasts for this class.</p>
      )}
      {broadcasts !== null && broadcasts.length > 0 && (
        <ul className="broadcast-list">
          {broadcasts.map((item) => (
            <li className="broadcast-row" key={item.id}>
              <div className="broadcast-row-main">
                <div className="broadcast-row-head">
                  <span className={`broadcast-badge broadcast-badge--${broadcastTone(item)}`}>
                    {broadcastHeadline(item)}
                  </span>
                </div>
                <p className="broadcast-message">{item.message}</p>
                <span className="broadcast-meta">{formatBroadcastTime(item.created_at)}</span>
              </div>
              <button
                className="secondary-button"
                disabled={busy}
                onClick={() => onDelete(item.id)}
                type="button"
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

/** Teacher-side broadcast composer for the selected class. Reloads the class list after each change. */
export default function TeacherBroadcastPanel({
  selected,
  onChanged,
}: {
  selected: TeacherClass
  /** Called after a send or delete so room and time changes reach the class list. */
  onChanged: () => void
}) {
  const classId = selected.id
  const [broadcasts, setBroadcasts] = useState<BroadcastItem[] | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [rooms, setRooms] = useState<ClassroomItem[]>([])
  const [draft, setDraft] = useState<BroadcastDraft>(EMPTY_DRAFT)
  const [busy, setBusy] = useState(false)
  const [formError, setFormError] = useState<string | null>(null)
  const [status, setStatus] = useState<string | null>(null)
  const [reloadToken, setReloadToken] = useState(0)

  useEffect(() => {
    let active = true
    getAllClassrooms()
      .then((list) => {
        if (!active) return
        setRooms([...list].sort((a, b) => a.room_code.localeCompare(b.room_code)))
      })
      .catch(() => {
        if (active) setRooms([])
      })
    return () => {
      active = false
    }
  }, [])

  useEffect(() => {
    let active = true
    setBroadcasts(null)
    setLoadError(null)
    getTeacherBroadcasts(classId)
      .then((list) => {
        if (active) setBroadcasts(list)
      })
      .catch((err: unknown) => {
        if (active) setLoadError(errorMessage(err))
      })
    return () => {
      active = false
    }
  }, [classId, reloadToken])

  const reloadAndNotify = () => {
    setReloadToken((prev) => prev + 1)
    onChanged()
  }

  const handleSubmit = async () => {
    const result = buildBroadcastBody(draft)
    if (!result.ok) {
      setFormError(result.error)
      setStatus(null)
      return
    }
    setBusy(true)
    setFormError(null)
    setStatus(null)
    try {
      await createTeacherBroadcast({ class_id: classId, ...result.body })
      setDraft((prev) => ({ ...prev, message: '' }))
      setStatus('Sent to your students.')
      reloadAndNotify()
    } catch (err) {
      setFormError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (broadcastId: string) => {
    setBusy(true)
    setFormError(null)
    setStatus(null)
    try {
      const outcome = await deleteTeacherBroadcast(broadcastId)
      setStatus(outcome.reverted ? 'Removed. The schedule is back to the timetable.' : 'Removed.')
      reloadAndNotify()
    } catch (err) {
      setFormError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="dashboard-card broadcast-card">
      <BroadcastPanelView
        broadcasts={broadcasts}
        busy={busy}
        draft={draft}
        formError={formError}
        loadError={loadError}
        onDelete={(id) => void handleDelete(id)}
        onDraftChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
        onSubmit={() => void handleSubmit()}
        rooms={rooms}
        status={status}
      />
    </section>
  )
}
