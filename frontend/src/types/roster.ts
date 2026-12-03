export type AttendanceStatus = 'Pending' | 'Present' | 'Left Early'

export interface RosterStudent {
  id: string
  name: string
  group: string
  status: AttendanceStatus
  override: boolean
  student_id?: string
  user_id?: string
  last_seen_seconds_ago?: number | null
  /** Points awarded in this class session (feature 07). */
  session_bonus_points?: number
  /** Semester bonus points for this subject (feature 07). */
  subject_activity_total?: number
  /** Checked in through a visiting lab from another group (feature 09). */
  is_visitor?: boolean
}
