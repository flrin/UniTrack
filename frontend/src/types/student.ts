import type { AttendanceStatus } from './roster'
import type { TeamsChannelSummary } from './teams'

export type StudentConfig = {
  group: string
  optionals: string[]
}

export type ScheduleItem = {
  class_id: string
  subject: string
  time: string
  building_name: string
  room?: string | null
  class_type?: string | null
  target_lat: number
  target_lng: number
  /**
   * ISO 8601 UTC timestamps from ClassSession. The `GET /api/student/schedule`
   * contract currently only returns the display string in `time`, so the
   * backend must also return these two fields for the heartbeat to know when a
   * class starts and ends.
   */
  start_time: string
  end_time: string
  status: AttendanceStatus
  /** Resolved Teams channel for this class, or null when none is configured. */
  teams?: TeamsChannelSummary | null
  /** Room from the timetable before any broadcast changed it. */
  scheduled_room?: string | null
  /** Minutes a broadcast pushed the start back (0 when on time). `start_time` already includes it. */
  delay_minutes?: number
  /** True when a teacher cancelled the class on the schedule. */
  is_cancelled?: boolean
}

/** Payload of `POST /api/student/checkin` (fired every 60s during a class). */
export type CheckInPayload = {
  class_id: string
  user_lat: number
  user_lng: number
}

/** Response of `POST /api/student/checkin`. */
export type CheckInResponse = {
  status: AttendanceStatus
  distance_meters: number
}
