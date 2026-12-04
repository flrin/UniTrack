import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useNow } from '../hooks/useNow'
import { useWebSocket } from '../hooks/useWebSocket'
import { confirmAction } from '../platform/dialogs'
import { openExternal } from '../platform/external'
import { buildApiUrl } from '../services/apiClient'
import { sendBrowserNotification } from '../services/notificationService'
import {
  cancelOfficeHourBooking,
  createOfficeHourBooking,
  listMyOfficeHourBookings,
  listOfficeHourTeachers,
  listTeacherSlots,
  parseOfficeHourEvent,
  requestInviteLink,
} from '../services/officeHoursService'
import type { OfficeHourBooking, OfficeHourSlot, OfficeHourTeacher } from '../types/officeHours'
import {
  AGENDA_MAX,
  WEEKDAY_NAMES,
  canCancel,
  cancellationNotice,
  formatSlotWindow,
  groupSlotsByDay,
  locationBadge,
  slotKey,
  validateAgenda,
} from '../utils/officeHours'
import './OfficeHours.css'

interface Props {
  /** Bump this to reload the teachers and bookings from outside. */
  refreshKey?: number
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Students browse teachers, pick a 15-minute slot, write an agenda, and manage their consultations. */
export default function OfficeHoursBookingPanel({ refreshKey = 0 }: Props) {
  const now = useNow(30000)
  const [teachers, setTeachers] = useState<OfficeHourTeacher[]>([])
  const [search, setSearch] = useState('')
  const [selectedTeacherId, setSelectedTeacherId] = useState<string | null>(null)
  const [slots, setSlots] = useState<OfficeHourSlot[]>([])
  const [selectedKey, setSelectedKey] = useState<string | null>(null)
  const [agenda, setAgenda] = useState('')
  const [bookings, setBookings] = useState<OfficeHourBooking[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  useWebSocket('/ws/user', (event) => {
    if (event.type !== 'office_hours.updated') return
    const update = parseOfficeHourEvent(event.payload)
    setReloadTick((tick) => tick + 1)
    if (!update || update.status !== 'cancelled' || update.cancelledBy !== 'teacher') return
    const booking = bookings.find((item) => item.id === update.bookingId)
    if (!booking) return
    const notice = cancellationNotice(booking, 'teacher')
    sendBrowserNotification(notice.title, { body: notice.body, tag: `office-hour-${booking.id}` })
  })

  useEffect(() => {
    const controller = new AbortController()
    listOfficeHourTeachers({ signal: controller.signal })
      .then((list) => setTeachers(list))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [refreshKey])

  useEffect(() => {
    const controller = new AbortController()
    listMyOfficeHourBookings({ signal: controller.signal })
      .then((list) => setBookings(list))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [refreshKey, reloadTick])

  useEffect(() => {
    if (!selectedTeacherId) {
      setSlots([])
      return
    }
    const controller = new AbortController()
    listTeacherSlots(selectedTeacherId, 14, { signal: controller.signal })
      .then((list) => setSlots(list))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [selectedTeacherId, reloadTick])

  const visibleTeachers = useMemo(() => {
    const needle = search.trim().toLowerCase()
    return teachers.filter((teacher) => needle === '' || teacher.teacherName.toLowerCase().includes(needle))
  }, [teachers, search])

  const dayGroups = useMemo(
    () => groupSlotsByDay(slots.filter((slot) => Date.parse(slot.slotStart) > now)),
    [slots, now],
  )
  const selectedTeacher = teachers.find((teacher) => teacher.teacherId === selectedTeacherId) ?? null
  const selectedSlot = slots.find((slot) => slotKey(slot) === selectedKey) ?? null

  const chooseTeacher = (teacherId: string) => {
    setSelectedTeacherId(teacherId)
    setSelectedKey(null)
    setAgenda('')
    setError(null)
    setMessage(null)
  }

  const handleBook = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!selectedSlot || !selectedTeacher) return
    const problem = validateAgenda(agenda)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await createOfficeHourBooking(selectedSlot, agenda)
      setMessage(`Booked ${formatSlotWindow(selectedSlot.slotStart, selectedSlot.slotEnd)} with ${selectedTeacher.teacherName}.`)
      setSelectedKey(null)
      setAgenda('')
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
      setReloadTick((tick) => tick + 1)
    } finally {
      setBusy(false)
    }
  }

  const handleCancel = async (booking: OfficeHourBooking) => {
    if (!(await confirmAction('Cancel this consultation? The slot becomes free for others.'))) return
    setBusy(true)
    setError(null)
    setMessage(null)
    try {
      await cancelOfficeHourBooking(booking.id, '')
      setMessage('Consultation cancelled.')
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
    <div className="office-hours">
      {error && <p className="error-message" role="alert">{error}</p>}
      {message && <p className="office-success" role="status">{message}</p>}

      <div className="office-layout">
        <section className="office-directory" aria-label="Teachers">
          <input
            aria-label="Search teachers"
            onChange={(event) => setSearch(event.target.value)}
            placeholder="Search teachers"
            type="search"
            value={search}
          />
          {teachers.length === 0 ? (
            <p className="office-hint">No teacher has published office hours yet.</p>
          ) : visibleTeachers.length === 0 ? (
            <p className="office-hint">No teacher matches that name.</p>
          ) : (
            <ul className="office-teacher-list">
              {visibleTeachers.map((teacher) => {
                const active = teacher.teacherId === selectedTeacherId
                return (
                  <li key={teacher.teacherId}>
                    <button
                      aria-pressed={active}
                      className={`office-teacher${active ? ' is-active' : ''}`}
                      onClick={() => chooseTeacher(teacher.teacherId)}
                      type="button"
                    >
                      <span className="office-teacher-name">{teacher.teacherName}</span>
                      {teacher.rules.map((rule) => (
                        <span className="office-badge" key={rule.id}>
                          {WEEKDAY_NAMES[rule.dayOfWeek]} {rule.startTimeLocal}–{rule.endTimeLocal} ·{' '}
                          {locationBadge(
                            rule.locationType,
                            rule.locationType === 'in_person' ? (rule.room ?? '') : (rule.meetingUrl ?? ''),
                          )}
                        </span>
                      ))}
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </section>

        <section className="office-slots" aria-label="Open slots">
          {!selectedTeacher ? (
            <p className="office-hint">Choose a teacher to see their open 15-minute slots.</p>
          ) : dayGroups.length === 0 ? (
            <p className="office-hint">No open slots in the next two weeks.</p>
          ) : (
            dayGroups.map((group) => (
              <div className="office-day" key={group.key}>
                <h4>{group.label}</h4>
                <div className="office-chips">
                  {group.slots.map((slot) => {
                    const key = slotKey(slot)
                    const tone = slot.isBooked ? 'is-booked' : key === selectedKey ? 'is-selected' : ''
                    return (
                      <button
                        className={`office-chip ${tone}`.trim()}
                        disabled={slot.isBooked}
                        key={key}
                        onClick={() => setSelectedKey(key)}
                        title={slot.isBooked ? 'Already booked' : undefined}
                        type="button"
                      >
                        {formatSlotWindow(slot.slotStart, slot.slotEnd)}
                      </button>
                    )
                  })}
                </div>
              </div>
            ))
          )}

          {selectedSlot && (
            <form className="office-agenda" onSubmit={(event) => void handleBook(event)}>
              <label className="office-field">
                <span>Agenda (required)</span>
                <textarea
                  maxLength={AGENDA_MAX}
                  onChange={(event) => setAgenda(event.target.value)}
                  placeholder="e.g. Thesis chapter 2 feedback"
                  rows={3}
                  value={agenda}
                />
              </label>
              <button className="primary-button" disabled={busy} type="submit">
                Confirm 15-min appointment
              </button>
            </form>
          )}
        </section>
      </div>

      <section className="office-mine" aria-label="My upcoming consultations">
        <h3>My upcoming consultations</h3>
        {bookings.length === 0 ? (
          <p className="office-hint">Nothing booked yet.</p>
        ) : (
          <ul className="office-booking-list">
            {bookings.map((booking) => {
              const cancelled = booking.status === 'cancelled'
              return (
                <li className={`office-booking${cancelled ? ' is-cancelled' : ''}`} key={booking.id}>
                  <div>
                    <strong>{booking.teacherName}</strong> · {formatSlotWindow(booking.slotStart, booking.slotEnd)}
                  </div>
                  <div className="office-hint">{locationBadge(booking.locationType, booking.locationDetail)}</div>
                  <div className="office-hint">{booking.agendaNote}</div>
                  {cancelled ? (
                    <div className="office-hint">
                      Cancelled by {booking.cancelledBy === 'teacher' ? 'the teacher' : 'you'}
                      {booking.cancellationReason ? `: ${booking.cancellationReason}` : ''}
                    </div>
                  ) : (
                    <div className="office-actions">
                      <button className="link-button" onClick={() => void handleInvite(booking)} type="button">
                        Download Invite (.ics)
                      </button>
                      {canCancel(booking, now) && (
                        <button
                          className="link-button is-danger"
                          disabled={busy}
                          onClick={() => void handleCancel(booking)}
                          type="button"
                        >
                          Cancel
                        </button>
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
