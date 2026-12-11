import type { ExamBase, ExamDraft, ExamFilter, ExamType, SeatSplit, StudentExamItem } from '../types/exam'

export const EXAM_TYPES: readonly ExamType[] = ['Exam', 'Retake', 'Colocviu']
export const EXAM_NOTE_MAX = 280
export const SEAT_LABEL_MAX = 80
export const MAX_SEAT_SPLITS = 20
export const NEXT_EXAM_PILL_DAYS = 14

// Mirrors `is_valid_scope` in backend/exams.py.
const SCOPE_PATTERN = /^(optional|retake_pool|[A-Za-z]{1,10}\d|\d{3}(\/[12])?|\d{3}-\d{3})$/i

const MS_PER_SECOND = 1000
const SECONDS_PER_DAY = 86400
const SECONDS_PER_HOUR = 3600

const pad = (value: number): string => String(value).padStart(2, '0')

export function normalizeExamType(value: unknown): ExamType {
  return (EXAM_TYPES as readonly unknown[]).includes(value) ? (value as ExamType) : 'Exam'
}

export function isValidScope(scope: string): boolean {
  return SCOPE_PATTERN.test(scope.trim())
}

export function examBadgeTone(examType: ExamType): 'exam' | 'retake' | 'colocviu' {
  if (examType === 'Retake') return 'retake'
  if (examType === 'Colocviu') return 'colocviu'
  return 'exam'
}

/** "3d 04h 12m" while more than a day is left, "4h 12m" within a day, "12m 05s" in the last hour. */
export function formatCountdown(totalSeconds: number): string {
  if (!Number.isFinite(totalSeconds)) return '—'
  const seconds = Math.max(0, Math.floor(totalSeconds))
  const days = Math.floor(seconds / SECONDS_PER_DAY)
  const hours = Math.floor((seconds % SECONDS_PER_DAY) / SECONDS_PER_HOUR)
  const minutes = Math.floor((seconds % SECONDS_PER_HOUR) / 60)
  if (days > 0) return `${days}d ${pad(hours)}h ${pad(minutes)}m`
  if (hours > 0) return `${hours}h ${pad(minutes)}m`
  return `${minutes}m ${pad(seconds % 60)}s`
}

/** The live status of an exam at `nowMs`, recomputed on every tick. */
export function examTimingLabel(exam: Pick<ExamBase, 'startTime' | 'endTime'>, nowMs: number): string {
  const start = Date.parse(exam.startTime)
  const end = Date.parse(exam.endTime)
  if (nowMs >= end) return 'Finished'
  if (nowMs >= start) return 'In progress'
  return `Starts in ${formatCountdown((start - nowMs) / MS_PER_SECOND)}`
}

/** The earliest exam that starts within the pill window, or null. */
export function nextExamSoon(
  exams: readonly StudentExamItem[],
  nowMs: number,
  withinDays: number = NEXT_EXAM_PILL_DAYS,
): StudentExamItem | null {
  const horizon = nowMs + withinDays * SECONDS_PER_DAY * MS_PER_SECOND
  let best: StudentExamItem | null = null
  let bestStart = Number.POSITIVE_INFINITY
  for (const exam of exams) {
    const start = Date.parse(exam.startTime)
    if (Number.isNaN(start) || start <= nowMs || start > horizon) continue
    if (start < bestStart) {
      best = exam
      bestStart = start
    }
  }
  return best
}

/** "Next exam in 3 days · Baze de date", or "today" when it starts within the day. */
export function formatNextExamPill(exam: StudentExamItem, nowMs: number): string {
  const days = Math.floor((Date.parse(exam.startTime) - nowMs) / (SECONDS_PER_DAY * MS_PER_SECOND))
  const when = days <= 0 ? 'today' : days === 1 ? 'in 1 day' : `in ${days} days`
  return `Next exam ${when} · ${exam.subject}`
}

export function filterExams(exams: readonly StudentExamItem[], filter: ExamFilter): StudentExamItem[] {
  if (filter === 'exams') return exams.filter((exam) => exam.examType !== 'Retake')
  if (filter === 'retakes') return exams.filter((exam) => exam.examType === 'Retake')
  return [...exams]
}

/** Subjects the student can still pin, matched against the query, capped for the dropdown. */
export function suggestSubjects(subjects: readonly string[], pinned: readonly string[], query: string, limit = 8): string[] {
  const needle = query.trim().toLowerCase()
  const pinnedKeys = new Set(pinned.map((subject) => subject.toLowerCase()))
  return subjects
    .filter((subject) => !pinnedKeys.has(subject.toLowerCase()))
    .filter((subject) => needle === '' || subject.toLowerCase().includes(needle))
    .slice(0, limit)
}

export function formatExamWindow(startIso: string, endIso: string): string {
  const start = new Date(startIso)
  const end = new Date(endIso)
  if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return ''
  const day = start.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' })
  const from = start.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  const to = end.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return `${day} · ${from}–${to}`
}

export function emptyExamDraft(): ExamDraft {
  return {
    subject: '',
    examType: 'Exam',
    targetScope: '',
    date: '',
    startTime: '',
    endTime: '',
    primaryRoom: '',
    seatSplits: [],
    seatSplitNote: '',
  }
}

/** The local date and time inputs for an existing exam, so the form opens filled in for an edit. */
export function draftFromExam(exam: ExamBase): ExamDraft {
  const start = new Date(exam.startTime)
  const end = new Date(exam.endTime)
  return {
    subject: exam.subject,
    examType: exam.examType,
    targetScope: exam.targetScope,
    date: `${start.getFullYear()}-${pad(start.getMonth() + 1)}-${pad(start.getDate())}`,
    startTime: `${pad(start.getHours())}:${pad(start.getMinutes())}`,
    endTime: `${pad(end.getHours())}:${pad(end.getMinutes())}`,
    primaryRoom: exam.primaryRoom,
    seatSplits: exam.seatSplits.map((split) => ({ ...split })),
    seatSplitNote: exam.seatSplitNote ?? '',
  }
}

/** A local date and time as an ISO 8601 UTC string, or null when either is missing or invalid. */
export function localWindowToIso(date: string, time: string): string | null {
  if (!date || !time) return null
  const ms = Date.parse(`${date}T${time}`)
  return Number.isNaN(ms) ? null : new Date(ms).toISOString()
}

export function addSeatSplitRow(splits: readonly SeatSplit[]): SeatSplit[] {
  return splits.length >= MAX_SEAT_SPLITS ? [...splits] : [...splits, { label: '', room: '' }]
}

export function removeSeatSplitRow(splits: readonly SeatSplit[], index: number): SeatSplit[] {
  return splits.filter((_, position) => position !== index)
}

export function updateSeatSplitRow(splits: readonly SeatSplit[], index: number, patch: Partial<SeatSplit>): SeatSplit[] {
  return splits.map((split, position) => (position === index ? { ...split, ...patch } : split))
}

/** Rows with both a label and a room. Blank rows are dropped; half-filled rows are a validation error. */
export function completeSeatSplits(splits: readonly SeatSplit[]): SeatSplit[] {
  return splits
    .map((split) => ({ label: split.label.trim(), room: split.room.trim() }))
    .filter((split) => split.label !== '' && split.room !== '')
}

/** Returns an error message, or null when the exam can be saved. Mirrors the server rules. */
export function validateExamDraft(draft: ExamDraft): string | null {
  if (draft.subject.trim() === '') return 'Choose the subject.'
  if (!EXAM_TYPES.includes(draft.examType)) return 'Choose the exam type.'
  if (!isValidScope(draft.targetScope)) {
    return 'Target scope must be a group (933/1), a base group (933), a range (931-932), a year code (IE3), optional, or retake_pool.'
  }
  const start = localWindowToIso(draft.date, draft.startTime)
  const end = localWindowToIso(draft.date, draft.endTime)
  if (!start || !end) return 'Set the date and both times.'
  if (Date.parse(end) <= Date.parse(start)) return 'The exam must end after it starts.'
  if (draft.primaryRoom.trim() === '') return 'Choose the primary room.'
  if (draft.seatSplits.length > MAX_SEAT_SPLITS) return `A window can have at most ${MAX_SEAT_SPLITS} seat splits.`
  for (const split of draft.seatSplits) {
    const label = split.label.trim()
    const room = split.room.trim()
    if ((label === '') !== (room === '')) return 'Each seat split needs both a label and a room.'
    if (label.length > SEAT_LABEL_MAX) return `A seat split label can have at most ${SEAT_LABEL_MAX} characters.`
  }
  if (draft.seatSplitNote.trim().length > EXAM_NOTE_MAX) {
    return `The seat note can have at most ${EXAM_NOTE_MAX} characters.`
  }
  return null
}

/** The payload for POST and PUT /api/teacher/exams. Throws when the draft is not valid. */
export function buildExamBody(draft: ExamDraft): Record<string, unknown> {
  const problem = validateExamDraft(draft)
  if (problem) throw new Error(problem)
  const note = draft.seatSplitNote.trim()
  return {
    subject: draft.subject.trim(),
    exam_type: draft.examType,
    target_scope: draft.targetScope.trim(),
    start_time: localWindowToIso(draft.date, draft.startTime),
    end_time: localWindowToIso(draft.date, draft.endTime),
    primary_room: draft.primaryRoom.trim(),
    seat_splits: completeSeatSplits(draft.seatSplits).map((split) => ({ label: split.label, room: split.room })),
    seat_split_note: note === '' ? null : note,
  }
}
