import { useNow } from '../hooks/useNow'
import type { AttendanceStatus } from '../types/roster'
import type { ScheduleItem } from '../types/student'
import { scheduleBadges } from '../utils/broadcasts'
import { getClassPhase, getTodaysClasses } from '../utils/classTime'
import type { ClassPhase } from '../utils/classTime'
import TeamsChannelBadge from './TeamsChannelBadge'
import './Broadcasts.css'
import './ScheduleList.css'

type AttendanceLabel = AttendanceStatus | 'Missed'

const PHASE_CLASS: Record<ClassPhase, string> = {
  Waiting: 'status-waiting',
  'Tracking Active': 'status-active',
  Ended: 'status-ended',
}

const ATTENDANCE_CLASS: Record<AttendanceLabel, string> = {
  Pending: 'status-pending',
  Present: 'status-present',
  Missed: 'status-missed',
  'Left Early': 'status-missed',
}

const CLASS_TYPE_LABELS: Record<string, string> = {
  curs: 'Lecture',
  laborator: 'Lab',
  seminar: 'Seminar',
}

function formatClassTypeLabel(rawType: string | null | undefined): string | null {
  const trimmed = rawType?.trim()
  if (!trimmed) return null
  return CLASS_TYPE_LABELS[trimmed.toLowerCase()] ?? trimmed
}

// A class that ended without the backend ever recording attendance was missed.
function getAttendanceLabel(phase: ClassPhase, status: AttendanceStatus): AttendanceLabel {
  return phase === 'Ended' && status === 'Pending' ? 'Missed' : status
}

/**
 * Today's classes. There is deliberately no check-in or start control: each
 * class's phase follows the clock and attendance is reported by the heartbeat.
 * Broadcast effects (moved room, delayed start, cancellation) show as badges.
 */
export default function ScheduleList({
  items,
  onOpenDetails,
}: {
  items: readonly ScheduleItem[]
  /** Shows a "Materials" button on each card. */
  onOpenDetails?: (item: ScheduleItem) => void
}) {
  const now = useNow()
  const todaysClasses = getTodaysClasses(items, now).sort(
    (a, b) => Date.parse(a.start_time) - Date.parse(b.start_time),
  )

  if (todaysClasses.length === 0) {
    return <p className="schedule-empty">No classes scheduled for today.</p>
  }

  return (
    <ul className="schedule-list">
      {todaysClasses.map((item) => {
        const phase = getClassPhase(item, now)
        const attendance = getAttendanceLabel(phase, item.status)
        const room = item.room?.trim()
        const classTypeLabel = formatClassTypeLabel(item.class_type)
        const badges = scheduleBadges(item)

        return (
          <li className={`schedule-item ${PHASE_CLASS[phase]}`} key={item.class_id}>
            <div className="schedule-time">{item.time}</div>
            <div className="schedule-details">
              <div className="schedule-subject-row">
                <div className="schedule-subject">{item.subject}</div>
                {classTypeLabel && (
                  <span className="class-type-tag">{classTypeLabel}</span>
                )}
              </div>
              <div className="schedule-building">
                {room && <span className="schedule-room">Room {room} · </span>}
                {item.building_name}
              </div>
              {badges.length > 0 && (
                <div className="broadcast-badges">
                  {badges.map((badge) => (
                    <span className={`broadcast-badge broadcast-badge--${badge.tone}`} key={badge.key}>
                      {badge.label}
                    </span>
                  ))}
                </div>
              )}
              {item.teams && <TeamsChannelBadge teams={item.teams} />}
              {onOpenDetails && (
                <button className="materials-button" onClick={() => onOpenDetails(item)} type="button">
                  Materials
                </button>
              )}
            </div>
            {!item.is_cancelled && (
              <div className="schedule-statuses">
                <span className={`status-badge ${PHASE_CLASS[phase]}`}>
                  {phase === 'Tracking Active' && (
                    <span aria-hidden="true" className="status-dot" />
                  )}
                  {phase}
                </span>
                <span className={`status-badge ${ATTENDANCE_CLASS[attendance]}`}>
                  {attendance}
                </span>
              </div>
            )}
          </li>
        )
      })}
    </ul>
  )
}
