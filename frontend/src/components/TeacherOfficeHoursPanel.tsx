import { useEffect, useState, type FormEvent } from 'react'
import { useNow } from '../hooks/useNow'
import { useWebSocket } from '../hooks/useWebSocket'
import { confirmAction } from '../platform/dialogs'
import { openExternal } from '../platform/external'
import { buildApiUrl } from '../services/apiClient'
import { sendBrowserNotification } from '../services/notificationService'
import { getAllClassrooms } from '../services/roomService'
import {
  cancelOfficeHourBooking,
  createOfficeHourRule,
  listMyOfficeHourBookings,
  listTeacherOfficeHourRules,
  pauseOfficeHourRule,
  parseOfficeHourEvent,
  requestInviteLink,
} from '../services/officeHoursService'
import type { OfficeHourBooking, OfficeHourRule, OfficeHourRuleDraft } from '../types/officeHours'
import type { ClassroomItem } from '../types/rooms'
import {
  CANCEL_REASON_MAX,
  RULE_NOTES_MAX,
  WEEKDAY_NAMES,
  canCancel,
  cancellationNotice,
  emptyRuleDraft,
  formatSlotWindow,
  locationBadge,
  validateRuleDraft,
} from '../utils/officeHours'
import './OfficeHours.css'

interface Props {
  /** Bump this to reload the blocks and consultations from outside. */
  refreshKey?: number
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Teachers open weekly blocks, and see and cancel the consultations booked in them. */
export default function TeacherOfficeHoursPanel({ refreshKey = 0 }: Props) {
  const now = useNow(30000)
  const [rules, setRules] = useState<OfficeHourRule[]>([])
  const [rooms, setRooms] = useState<ClassroomItem[]>([])
  const [bookings, setBookings] = useState<OfficeHourBooking[]>([])
  const [draft, setDraft] = useState<OfficeHourRuleDraft>(emptyRuleDraft)
  const [reasons, setReasons] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  useWebSocket('/ws/user', (event) => {
    if (event.type !== 'office_hours.updated') return
    const update = parseOfficeHourEvent(event.payload)
    setReloadTick((tick) => tick + 1)
    if (!update || update.status !== 'cancelled' || update.cancelledBy !== 'student') return
    const booking = bookings.find((item) => item.id === update.bookingId)
    if (!booking) return
    const notice = cancellationNotice(booking, 'student')
    sendBrowserNotification(notice.title, { body: notice.body, tag: `office-hour-${booking.id}` })
  })

  useEffect(() => {
    const controller = new AbortController()
    getAllClassrooms({ signal: controller.signal })
      .then((list) => setRooms(list))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    Promise.all([
      listTeacherOfficeHourRules({ signal: controller.signal }),
      listMyOfficeHourBookings({ signal: controller.signal }),
    ])
      .then(([ruleList, bookingList]) => {
        setRules(ruleList)
        setBookings(bookingList)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [refreshKey, reloadTick])

  const update = (patch: Partial<OfficeHourRuleDraft>) => setDraft((current) => ({ ...current, ...patch }))

  const handlePublish = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const problem = validateRuleDraft(draft)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await createOfficeHourRule(draft)
      setMessage('Office hours published. Students can book 15-minute slots in the next two weeks.')
      setDraft(emptyRuleDraft())
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handlePause = async (rule: OfficeHourRule) => {
    if (!(await confirmAction('Pause this block? Its open slots disappear. Booked consultations stay.'))) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await pauseOfficeHourRule(rule.id)
      setMessage('Block paused.')
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async (booking: OfficeHourBooking) => {
    const reason = (reasons[booking.id] ?? '').trim()
    if (reason.length > CANCEL_REASON_MAX) {
      setError(`The reason can have at most ${CANCEL_REASON_MAX} characters.`)
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await cancelOfficeHourBooking(booking.id, reason)
      setMessage(`Cancelled the consultation with ${booking.studentName}.`)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleInvite = async (booking: OfficeHourBooking) => {
    setError(null)
    try {
      const url = await requestInviteLink(booking.id)
      await openExternal(buildApiUrl(url))
    } catch (err: unknown) {
      setError(errorText(err))
    }
  }

  return (
    <div className="office-hours teacher-office-hours">
      {error && <p className="error-message" role="alert">{error}</p>}
      {message && <p className="office-success" role="status">{message}</p>}

      <form className="office-form" onSubmit={(event) => void handlePublish(event)}>
        <h3>Publish office hours</h3>
        <p className="office-hint">A weekly block is cut into 15-minute appointments that students can book.</p>
        <div className="office-form-grid">
          <label className="office-field">
            <span>Day</span>
            <select onChange={(event) => update({ dayOfWeek: Number(event.target.value) })} value={draft.dayOfWeek}>
              {WEEKDAY_NAMES.map((name, index) => (
                <option key={name} value={index}>
                  {name}
                </option>
              ))}
            </select>
          </label>
          <label className="office-field">
            <span>From</span>
            <input onChange={(event) => update({ startTimeLocal: event.target.value })} type="time" value={draft.startTimeLocal} />
          </label>
          <label className="office-field">
            <span>To</span>
            <input onChange={(event) => update({ endTimeLocal: event.target.value })} type="time" value={draft.endTimeLocal} />
          </label>
          <label className="office-field">
            <span>Where</span>
            <select
              onChange={(event) => update({ locationType: event.target.value === 'online' ? 'online' : 'in_person' })}
              value={draft.locationType}
            >
              <option value="in_person">In person</option>
              <option value="online">Online</option>
            </select>
          </label>
          {draft.locationType === 'in_person' ? (
            <label className="office-field">
              <span>Room</span>
              <select onChange={(event) => update({ room: event.target.value })} value={draft.room}>
                <option value="">Choose a room…</option>
                {rooms.map((room) => (
                  <option key={room.room_code} value={room.room_code}>
                    {room.room_code} · {room.building_name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <label className="office-field">
              <span>Meeting link</span>
              <input
                onChange={(event) => update({ meetingUrl: event.target.value })}
                placeholder="https://teams.microsoft.com/…"
                type="url"
                value={draft.meetingUrl}
              />
            </label>
          )}
          <label className="office-field">
            <span>Notes for students (optional)</span>
            <input
              maxLength={RULE_NOTES_MAX}
              onChange={(event) => update({ notes: event.target.value })}
              placeholder="Thesis advising and OS/OOP questions"
              type="text"
              value={draft.notes}
            />
          </label>
        </div>
        <button className="primary-button" disabled={busy} type="submit">
          Publish office hours
        </button>
      </form>

      <h3>My weekly blocks</h3>
      {rules.filter((rule) => rule.isActive).length === 0 ? (
        <p className="office-hint">No active blocks.</p>
      ) : (
        <ul className="office-booking-list">
          {rules
            .filter((rule) => rule.isActive)
            .map((rule) => (
              <li className="office-booking" key={rule.id}>
                <div>
                  <strong>{WEEKDAY_NAMES[rule.dayOfWeek]}</strong> {rule.startTimeLocal}–{rule.endTimeLocal}
                </div>
                <div className="office-hint">
                  {locationBadge(rule.locationType, rule.locationType === 'in_person' ? (rule.room ?? '') : (rule.meetingUrl ?? ''))}
                </div>
                <div className="office-actions">
                  <button className="link-button is-danger" disabled={busy} onClick={() => void handlePause(rule)} type="button">
                    Pause block
                  </button>
                </div>
              </li>
            ))}
        </ul>
      )}

      <section className="office-mine" aria-label="Booked consultations">
        <h3>Booked consultations</h3>
        {bookings.length === 0 ? (
          <p className="office-hint">No consultations booked yet.</p>
        ) : (
          <ul className="office-booking-list">
            {bookings.map((booking) => {
              const cancelled = booking.status === 'cancelled'
              return (
                <li className={`office-booking${cancelled ? ' is-cancelled' : ''}`} key={booking.id}>
                  <div>
                    <strong>{booking.studentName}</strong> · {formatSlotWindow(booking.slotStart, booking.slotEnd)}
                  </div>
                  <div className="office-hint">{locationBadge(booking.locationType, booking.locationDetail)}</div>
                  <div className="office-hint">Agenda: {booking.agendaNote}</div>
                  {cancelled ? (
                    <div className="office-hint">
                      Cancelled by {booking.cancelledBy === 'teacher' ? 'you' : 'the student'}
                      {booking.cancellationReason ? `: ${booking.cancellationReason}` : ''}
                    </div>
                  ) : (
                    <div className="office-actions">
                      <button className="link-button" onClick={() => void handleInvite(booking)} type="button">
                        Download .ics
                      </button>
                      {canCancel(booking, now) && (
                        <>
                          <input
                            aria-label={`Reason for cancelling ${booking.studentName}`}
                            maxLength={CANCEL_REASON_MAX}
                            onChange={(event) => setReasons((current) => ({ ...current, [booking.id]: event.target.value }))}
                            placeholder="Reason (optional)"
                            type="text"
                            value={reasons[booking.id] ?? ''}
                          />
                          <button
                            className="link-button is-danger"
                            disabled={busy}
                            onClick={() => void handleCancel(booking)}
                            type="button"
                          >
                            Cancel with reason
                          </button>
                        </>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
      </section>
    </div>
  )
}
