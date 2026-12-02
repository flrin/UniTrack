import type { TeacherClass } from '../types/teacher'

/**
 * Parses a time string like "10:00", "10:00 AM", "14:30", "2:00 PM" into a Date object on baseDate.
 */
export function parseTimeString(timeStr: string, baseDate: Date): Date | null {
  if (!timeStr) return null
  const match = timeStr.trim().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/i)
  if (!match) return null
  let hour = parseInt(match[1], 10)
  const minute = match[2] ? parseInt(match[2], 10) : 0
  const ampm = match[3]?.toLowerCase()
  if (ampm === 'pm' && hour < 12) hour += 12
  if (ampm === 'am' && hour === 12) hour = 0
  const d = new Date(baseDate)
  d.setHours(hour, minute, 0, 0)
  return d
}

/**
 * Extracts start and end Date objects for a TeacherClass, prioritizing ISO timestamps
 * start_time / end_time and falling back to parsing the time string ("10:00 - 12:00").
 */
export function parseClassTimes(
  item: TeacherClass,
  referenceDate: Date = new Date(),
): { start: Date | null; end: Date | null } {
  if (item.start_time && item.end_time) {
    const s = new Date(item.start_time)
    const e = new Date(item.end_time)
    if (!isNaN(s.getTime()) && !isNaN(e.getTime())) {
      return { start: s, end: e }
    }
  }

  if (item.time && item.time.includes('-')) {
    const parts = item.time.split('-').map((p) => p.trim())
    if (parts.length === 2) {
      const s = parseTimeString(parts[0], referenceDate)
      const e = parseTimeString(parts[1], referenceDate)
      if (s && e) {
        return { start: s, end: e }
      }
    }
  }

  return { start: null, end: null }
}

/**
 * Checks whether a class has already ended relative to the reference time.
 */
export function isClassPast(item: TeacherClass, now: Date = new Date()): boolean {
  const { end } = parseClassTimes(item, now)
  return Boolean(end && end.getTime() < now.getTime())
}

/**
 * Checks whether a class is currently in session relative to the reference time.
 */
export function isClassOngoing(item: TeacherClass, now: Date = new Date()): boolean {
  const { start, end } = parseClassTimes(item, now)
  return Boolean(start && end && now.getTime() >= start.getTime() && now.getTime() < end.getTime())
}

/**
 * Finds the most relevant current class:
 * 1. Currently active class (start <= now < end)
 * 2. Nearest upcoming class (start >= now)
 * 3. Fallback to first class (or last class if all have finished)
 */
export function findCurrentClass(
  items: TeacherClass[],
  now: Date = new Date(),
): TeacherClass | null {
  if (!items || items.length === 0) return null
  const nowMs = now.getTime()

  // 1. Currently active / ongoing class
  for (const c of items) {
    const { start, end } = parseClassTimes(c, now)
    if (start && end && nowMs >= start.getTime() && nowMs < end.getTime()) {
      return c
    }
  }

  // 2. Nearest upcoming class
  const upcoming = items
    .map((c) => ({ item: c, times: parseClassTimes(c, now) }))
    .filter(({ times }) => times.start && times.start.getTime() >= nowMs)
    .sort((a, b) => a.times.start!.getTime() - b.times.start!.getTime())

  if (upcoming.length > 0) {
    return upcoming[0].item
  }

  // 3. Fallback: if all classes are past, return the last class; otherwise the first
  const allPast = items.every((c) => isClassPast(c, now))
  if (allPast) {
    return items[items.length - 1]
  }

  return items[0]
}
