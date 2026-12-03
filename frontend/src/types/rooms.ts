export type RoomAvailabilityStatus = 'free_now' | 'free_soon'

export type FreeRoomsSortBy = 'duration' | 'distance'

/** One room that is free now (or soon), as returned by `GET /api/rooms/free`. */
export interface FreeRoomItem {
  room_code: string
  building_name: string
  building_group: string
  target_lat: number
  target_lng: number
  status: RoomAvailabilityStatus
  status_label: string
  /** "14:00" when a later class ends the free window, otherwise null. */
  free_until_time: string | null
  free_for_minutes: number | null
  free_in_minutes: number | null
  distance_meters: number | null
  next_class_subject: string | null
}

/** A physical room, as returned by `GET /api/rooms/all`. */
export interface ClassroomItem {
  room_code: string
  building_name: string
  building_group: string
  target_lat: number
  target_lng: number
}
