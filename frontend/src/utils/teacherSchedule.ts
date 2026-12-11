import type { TeacherClass } from '../types/teacher'
import { campusDateKey, campusTodayKey } from './commute'

/**
 * The sessions that start on today's campus date, in the order given.
 * The teacher endpoint returns every assigned session of the semester when no date is sent,
 * so the Teacher page keeps only the ones starting today. Items without a valid start time are dropped.
 */
export function todayTeacherClasses(items: TeacherClass[], now: Date = new Date()): TeacherClass[] {
  const todayKey = campusTodayKey(now)
  return items.filter((item) => {
    if (!item.start_time || Number.isNaN(Date.parse(item.start_time))) return false
    return campusDateKey(item.start_time) === todayKey
  })
}
