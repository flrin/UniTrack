export type CommuteMode = 'walk' | 'bus'

export type CommuteSource = 'heuristic' | 'google_distance_matrix'

/** A back-to-back class pair in different buildings, from `GET /api/student/commutes`. */
export interface CommuteLeg {
  from_class_id: string
  from_subject: string
  from_building: string
  from_room: string | null
  from_end_time: string
  to_class_id: string
  to_subject: string
  to_building: string
  to_room: string | null
  to_start_time: string
  to_lat: number
  to_lng: number
  gap_minutes: number
  distance_meters: number
  walking_minutes: number
  bus_minutes: number
  recommended_mode: CommuteMode
  recommended_minutes: number
  buffer_minutes: number
  leave_by_time: string
  tight_connection: boolean
  source: CommuteSource
}
