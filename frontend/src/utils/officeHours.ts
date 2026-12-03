import type { OfficeHourBooking, OfficeHourLocationType, OfficeHourRuleDraft, OfficeHourSlot } from '../types/officeHours'

export const AGENDA_MIN = 5
export const AGENDA_MAX = 400
export const CANCEL_REASON_MAX = 280
export const RULE_NOTES_MAX = 200
export const SLOT_MINUTES = 15

export const WEEKDAY_NAMES: readonly string[] = [
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
  'Sunday',
]

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/

function minutesOf(value: string): number | null {
  const match = HHMM.exec(value.trim())
  if (!match) return null
  return Number(match[1]) * 60 + Number(match[2])
}

export function emptyRuleDraft(): OfficeHourRuleDraft {
  return {
    dayOfWeek: 3,
    startTimeLocal: '14:00',
    endTimeLocal: '15:00',
    locationType: 'in_person',
    room: '',
    meetingUrl: '',
    notes: '',
  }
}

/** Returns an error message, or null when the block can be published. Mirrors the server rules. */
export function validateRuleDraft(draft: OfficeHourRuleDraft): string | null {
  if (!Number.isInteger(draft.dayOfWeek) || draft.dayOfWeek < 0 || draft.dayOfWeek > 6) {
    return 'Choose the day of the week.'
  }
  const start = minutesOf(draft.startTimeLocal)
  const end = minutesOf(draft.endTimeLocal)
  if (start === null || end === null) return 'Use the HH:MM format for both times.'
  if (end - start < SLOT_MINUTES) return 'The block must be at least 15 minutes long.'
  if (draft.locationType === 'in_person' && draft.room.trim() === '') return 'Choose a room for an in-person block.'
  if (draft.locationType === 'online' && !/^https?:\/\//.test(draft.meetingUrl.trim())) {
    return 'An online block needs a meeting link that starts with https://.'
  }
  if (draft.notes.trim().length > RULE_NOTES_MAX) return `Notes can have at most ${RULE_NOTES_MAX} characters.`
  return null
}

/** The payload for POST /api/teacher/office-hours/rules. Blank text becomes null. */
export function buildRuleBody(draft: OfficeHourRuleDraft): Record<string, unknown> {
  const online = draft.locationType === 'online'
  const notes = draft.notes.trim()
  return {
    day_of_week: draft.dayOfWeek,
    start_time_local: draft.startTimeLocal.trim(),
    end_time_local: draft.endTimeLocal.trim(),
    location_type: draft.locationType,
    room: online ? null : draft.room.trim(),
    meeting_url: online ? draft.meetingUrl.trim() : null,
    notes: notes === '' ? null : notes,
  }
}

/** Returns an error message, or null when the agenda can be sent. */
export function validateAgenda(note: string): string | null {
  const length = note.trim().length
  if (length < AGENDA_MIN) return `Write at least ${AGENDA_MIN} characters about what you want to cover.`
  if (length > AGENDA_MAX) return `The agenda can have at most ${AGENDA_MAX} characters.`
  return null
}

export function buildBookingBody(slot: OfficeHourSlot, agendaNote: string): Record<string, unknown> {
  return {
    rule_id: slot.ruleId,
    slot_start: slot.slotStart,
    agenda_note: agendaNote.trim(),
  }
}

export function formatSlotTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

export function formatSlotWindow(startIso: string, endIso: string): string {
  const start = formatSlotTime(startIso)
  const end = formatSlotTime(endIso)
  return start && end ? `${start}–${end}` : ''
}

export interface SlotDayGroup {
  /** YYYY-MM-DD in the browser's local time */
  key: string
  label: string
  slots: OfficeHourSlot[]
}

/** Slots grouped by their local day, in time order. */
export function groupSlotsByDay(slots: readonly OfficeHourSlot[]): SlotDayGroup[] {
  const groups = new Map<string, SlotDayGroup>()
  const sorted = [...slots].sort((a, b) => Date.parse(a.slotStart) - Date.parse(b.slotStart))
  for (const slot of sorted) {
    const date = new Date(slot.slotStart)
    if (Number.isNaN(date.getTime())) continue
    const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        label: date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' }),
        slots: [],
      }
      groups.set(key, group)
    }
    group.slots.push(slot)
  }
  return [...groups.values()]
}

export function locationBadge(locationType: OfficeHourLocationType, locationDetail: string): string {
  if (locationType === 'in_person') return `In person · ${locationDetail}`
  if (/teams\.microsoft\.com/i.test(locationDetail)) return 'Online · MS Teams'
  return 'Online'
}

export function canCancel(booking: Pick<OfficeHourBooking, 'status' | 'slotStart'>, nowMs: number): boolean {
  return booking.status === 'confirmed' && Date.parse(booking.slotStart) > nowMs
}

export function slotKey(slot: Pick<OfficeHourSlot, 'ruleId' | 'slotStart'>): string {
  return `${slot.ruleId}|${slot.slotStart}`
}

/** A short line for a browser notification when a consultation is cancelled. */
export function cancellationNotice(booking: Pick<OfficeHourBooking, 'slotStart' | 'teacherName' | 'studentName'>, by: 'student' | 'teacher'): { title: string; body: string } {
  const when = formatSlotTime(booking.slotStart)
  const who = by === 'teacher' ? booking.teacherName : booking.studentName
  return {
    title: 'Consultation cancelled',
    body: `${who} cancelled the office hours at ${when}.`,
  }
}
