import type { TeamsChannelSummary } from './teams'

export type BroadcastCategory = 'general' | 'room_change' | 'delayed_start' | 'cancelled'

/** One teacher broadcast, as returned by the broadcast endpoints and the `broadcast.created` event. */
export type BroadcastItem = {
  id: string
  class_session_id: string
  subject: string
  category: BroadcastCategory
  message: string
  apply_schedule_override: boolean
  original_room: string | null
  new_room: string | null
  delay_minutes: number | null
  /** True only when a cancellation is applied to the schedule. */
  is_cancelled: boolean
  created_at: string
  teams?: TeamsChannelSummary | null
}

/** The broadcast fields shared by create requests. */
export type BroadcastBody = {
  category: BroadcastCategory
  message: string
  apply_schedule_override: boolean
  new_room?: string
  delay_minutes?: number
}

/** Body of `POST /api/teacher/broadcasts`. */
export type BroadcastCreatePayload = BroadcastBody & { class_id: string }

/** Response of `DELETE /api/teacher/broadcasts/{id}`. `reverted` is true when the schedule changed back. */
export type BroadcastDeleteResult = { id: string; reverted: boolean }

/** Envelope pushed over the WebSocket hub (roadmap §3.6). */
export type RealtimeEnvelope = {
  type: string
  class_id: string | null
  payload: Record<string, unknown>
  timestamp: string
}
