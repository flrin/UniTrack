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
}
