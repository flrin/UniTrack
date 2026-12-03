import type { CommuteLeg } from '../types/commute'

export const CAMPUS_TIME_ZONE = 'Europe/Bucharest'
export const HEADS_UP_MINUTES = 5

/** `ended` once the class has started; the card hides those legs. */
export type CommuteState = 'upcoming' | 'heads_up' | 'leave_now' | 'ended'

const MINUTE_MS = 60_000

/**
 * Where a leg stands at `nowMs`: upcoming, the heads-up window before leave-by, leave-now
 * (from leave-by until the class starts), or ended.
 */
export function evaluateCommuteState(
  leg: CommuteLeg,
  nowMs: number,
  headsUpMinutes: number = HEADS_UP_MINUTES,
): CommuteState {
  if (nowMs >= Date.parse(leg.to_start_time)) return 'ended'
  const leaveMs = Date.parse(leg.leave_by_time)
  if (nowMs >= leaveMs) return 'leave_now'
  if (nowMs >= leaveMs - headsUpMinutes * MINUTE_MS) return 'heads_up'
  return 'upcoming'
}

/** Whole minutes until leave-by, rounded up and never negative. */
export function minutesUntilLeave(leg: CommuteLeg, nowMs: number): number {
  return Math.max(0, Math.ceil((Date.parse(leg.leave_by_time) - nowMs) / MINUTE_MS))
}

const clockFormatter = new Intl.DateTimeFormat('en-GB', {
  hour: '2-digit',
  minute: '2-digit',
  timeZone: CAMPUS_TIME_ZONE,
})

const dayFormatter = new Intl.DateTimeFormat('en-CA', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  timeZone: CAMPUS_TIME_ZONE,
})

/** "11:59" for an ISO timestamp, in campus time. */
export function formatClockTime(iso: string): string {
  return clockFormatter.format(new Date(iso))
}

/** "2026-11-10" for an ISO timestamp, in campus time. */
export function campusDateKey(iso: string): string {
  return dayFormatter.format(new Date(iso))
}

/** "2026-11-10" for `now` (default: the current moment), in campus time. */
export function campusTodayKey(now: Date = new Date()): string {
  return dayFormatter.format(now)
}

export function formatRoute(leg: CommuteLeg): string {
  return `${leg.from_building} → ${leg.to_building}`
}

export function formatTravelSummary(leg: CommuteLeg): string {
  return `~${leg.walking_minutes} min walk · ~${leg.bus_minutes} min bus`
}

export function formatTightWarning(leg: CommuteLeg): string {
  return `Tight gap (${leg.gap_minutes} min gap vs ${leg.recommended_minutes} min ${leg.recommended_mode})`
}

export function formatLeaveByLabel(leg: CommuteLeg): string {
  return `Leave by ${formatClockTime(leg.leave_by_time)}`
}

export function buildMapsLink(leg: CommuteLeg): string {
  return `https://www.google.com/maps/dir/?api=1&destination=${leg.to_lat},${leg.to_lng}`
}
