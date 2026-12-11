import type { TeamsChannelSummary } from './teams'

export type TeacherClass = {
  class_id: string
  id: string
  subject: string
  group: string
  required_group?: string
  time: string
  building_name?: string
  room?: string | null
  class_type?: string | null
  is_optional?: boolean
  start_time?: string
  end_time?: string
  teams?: TeamsChannelSummary | null
  /** Room from the timetable before any broadcast changed it. */
  scheduled_room?: string | null
  delay_minutes?: number
  is_cancelled?: boolean
}
