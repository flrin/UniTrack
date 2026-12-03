export type OfficeHourLocationType = 'in_person' | 'online'

export type OfficeHourBookingStatus = 'confirmed' | 'cancelled'

/** Who cancelled a consultation. Null while it is still confirmed. */
export type OfficeHourCanceller = 'student' | 'teacher' | null

/** A weekly block a teacher opened (`GET /api/office-hours/teachers`, `GET /api/teacher/office-hours/rules`). */
export interface OfficeHourRule {
  id: string
  teacherId: string
  /** 0 = Monday .. 6 = Sunday, campus local */
  dayOfWeek: number
  /** "HH:MM", campus local */
  startTimeLocal: string
  endTimeLocal: string
  locationType: OfficeHourLocationType
  room: string | null
  buildingName: string | null
  meetingUrl: string | null
  notes: string | null
  isActive: boolean
}

export interface OfficeHourTeacher {
  teacherId: string
  teacherName: string
  rules: OfficeHourRule[]
}

/** One bookable 15-minute slot (`GET /api/office-hours/teachers/{id}/slots`). */
export interface OfficeHourSlot {
  ruleId: string
  /** ISO 8601 UTC */
  slotStart: string
  slotEnd: string
  locationType: OfficeHourLocationType
  locationDetail: string
  isBooked: boolean
  bookedByMe: boolean
}

/** A consultation, seen by its teacher or its student (`GET /api/office-hours/my-bookings`). */
export interface OfficeHourBooking {
  id: string
  ruleId: string | null
  teacherId: string
  teacherName: string
  studentId: string
  studentName: string
  slotStart: string
  slotEnd: string
  locationType: OfficeHourLocationType
  locationDetail: string
  agendaNote: string
  status: OfficeHourBookingStatus
  cancelledBy: OfficeHourCanceller
  cancellationReason: string | null
  createdAt: string
}

/** The `office_hours.updated` payload on the user channel. */
export interface OfficeHourEvent {
  bookingId: string
  status: OfficeHourBookingStatus
  cancelledBy: OfficeHourCanceller
  slotStart: string
}

/** Form state for publishing a weekly block. */
export interface OfficeHourRuleDraft {
  dayOfWeek: number
  startTimeLocal: string
  endTimeLocal: string
  locationType: OfficeHourLocationType
  room: string
  meetingUrl: string
  notes: string
}
