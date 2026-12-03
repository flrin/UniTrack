import type {
  BroadcastBody,
  BroadcastCategory,
  BroadcastItem,
} from '../types/broadcast'

export const MAX_BROADCAST_MESSAGE_LENGTH = 500
export const MIN_DELAY_MINUTES = 1
export const MAX_DELAY_MINUTES = 240

export type BroadcastPreset = 'notice' | 'room_change' | 'delayed_start' | 'cancelled'

export const PRESET_LABELS: Record<BroadcastPreset, string> = {
  notice: 'Notice',
  room_change: 'Room change',
  delayed_start: 'Delayed start',
  cancelled: 'Cancel class',
}

/** Label for a stored broadcast. "Cancellation" covers a cancel notice that did not change the schedule. */
export const CATEGORY_LABELS: Record<BroadcastCategory, string> = {
  general: 'Notice',
  room_change: 'Room change',
  delayed_start: 'Delayed start',
  cancelled: 'Cancellation',
}

const PRESET_CATEGORY: Record<BroadcastPreset, BroadcastCategory> = {
  notice: 'general',
  room_change: 'room_change',
  delayed_start: 'delayed_start',
  cancelled: 'cancelled',
}

/** The checkbox that turns a preset into a schedule change. Off means the message is sent alone. */
export const APPLY_CHECKBOX_LABELS: Record<Exclude<BroadcastPreset, 'notice'>, string> = {
  room_change: 'Also move the class to another room',
  delayed_start: 'Also push the class start back',
  cancelled: 'Also mark the class as cancelled',
}

export interface BroadcastDraft {
  preset: BroadcastPreset
  message: string
  applyToSchedule: boolean
  newRoom: string
  delayMinutes: string
}

export const EMPTY_DRAFT: BroadcastDraft = {
  preset: 'notice',
  message: '',
  applyToSchedule: false,
  newRoom: '',
  delayMinutes: '',
}

export type BroadcastBuildResult = { ok: true; body: BroadcastBody } | { ok: false; error: string }

/** Turns the composer draft into a request body, or the first validation message. Mirrors the backend rules. */
export function buildBroadcastBody(draft: BroadcastDraft): BroadcastBuildResult {
  const message = draft.message.trim()
  if (!message) {
    return { ok: false, error: 'Write a message for your students.' }
  }
  if (message.length > MAX_BROADCAST_MESSAGE_LENGTH) {
    return { ok: false, error: `Keep the message under ${MAX_BROADCAST_MESSAGE_LENGTH} characters.` }
  }

  const body: BroadcastBody = {
    category: PRESET_CATEGORY[draft.preset],
    message,
    apply_schedule_override: false,
  }
  if (draft.preset === 'notice' || !draft.applyToSchedule) {
    return { ok: true, body }
  }

  body.apply_schedule_override = true
  if (draft.preset === 'room_change') {
    const room = draft.newRoom.trim()
    if (!room) {
      return { ok: false, error: 'Choose the new room.' }
    }
    body.new_room = room
  } else if (draft.preset === 'delayed_start') {
    const raw = draft.delayMinutes.trim()
    const minutes = Number(raw)
    if (!/^\d+$/.test(raw) || minutes < MIN_DELAY_MINUTES || minutes > MAX_DELAY_MINUTES) {
      return {
        ok: false,
        error: `Enter a delay between ${MIN_DELAY_MINUTES} and ${MAX_DELAY_MINUTES} minutes.`,
      }
    }
    body.delay_minutes = minutes
  }
  return { ok: true, body }
}

/** Short headline for a stored broadcast. Schedule effects are named only when they were applied. */
export function broadcastHeadline(
  item: Pick<BroadcastItem, 'category' | 'apply_schedule_override' | 'new_room' | 'delay_minutes' | 'is_cancelled'>,
): string {
  if (item.is_cancelled) return 'Class cancelled'
  if (item.apply_schedule_override && item.category === 'room_change' && item.new_room) {
    return `Moved to room ${item.new_room}`
  }
  if (item.apply_schedule_override && item.category === 'delayed_start' && item.delay_minutes) {
    return `Starts ${item.delay_minutes} min later`
  }
  return CATEGORY_LABELS[item.category]
}

/** Title used for toasts and browser notifications, e.g. "Baze de date: Moved to room DC504". */
export function broadcastTitle(item: Pick<BroadcastItem, 'subject' | 'category' | 'apply_schedule_override' | 'new_room' | 'delay_minutes' | 'is_cancelled'>): string {
  const subject = item.subject.trim() || 'Class update'
  return `${subject}: ${broadcastHeadline(item)}`
}

export type BroadcastTone = 'neutral' | 'info' | 'alert'

export function broadcastTone(item: Pick<BroadcastItem, 'apply_schedule_override' | 'is_cancelled'>): BroadcastTone {
  if (item.is_cancelled) return 'alert'
  return item.apply_schedule_override ? 'info' : 'neutral'
}

export interface ScheduleBadge {
  key: string
  label: string
  tone: 'alert' | 'info'
}

export interface ScheduleBadgeSource {
  room?: string | null
  scheduled_room?: string | null
  delay_minutes?: number
  is_cancelled?: boolean
}

/** Badges for a class card: cancelled, moved room, or delayed start. A cancelled class shows only that badge. */
export function scheduleBadges(item: ScheduleBadgeSource): ScheduleBadge[] {
  if (item.is_cancelled) {
    return [{ key: 'cancelled', label: 'Cancelled', tone: 'alert' }]
  }
  const badges: ScheduleBadge[] = []
  const room = item.room?.trim()
  const scheduledRoom = item.scheduled_room?.trim()
  if (room && scheduledRoom && room !== scheduledRoom) {
    badges.push({ key: 'moved', label: `Moved to ${room}`, tone: 'info' })
  }
  if ((item.delay_minutes ?? 0) > 0) {
    badges.push({ key: 'delayed', label: `Delayed +${item.delay_minutes} min`, tone: 'info' })
  }
  return badges
}

const TIME_FORMAT = new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Europe/Bucharest',
  day: '2-digit',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
})

export function formatBroadcastTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  return TIME_FORMAT.format(date)
}
