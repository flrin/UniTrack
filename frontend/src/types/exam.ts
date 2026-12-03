/** A scheduled exam, colocviu, or retake sitting (feature 13). */
export type ExamType = 'Exam' | 'Retake' | 'Colocviu'

/** Filter for the student tracker: every exam, exams and colocvii only, or retakes only. */
export type ExamFilter = 'all' | 'exams' | 'retakes'

export interface SeatSplit {
  /** e.g. "931-932 (A-M)", "933/1", "IE3" */
  label: string
  /** A `Classroom.room_code` */
  room: string
}

/** The fields every exam shape shares. */
export interface ExamBase {
  id: string
  subject: string
  examType: ExamType
  /** `optional`, `retake_pool`, a group (933/1), a base group (933), a range (931-932), or a year code (IE3) */
  targetScope: string
  /** ISO 8601 UTC */
  startTime: string
  endTime: string
  primaryRoom: string
  buildingName: string | null
  seatSplits: SeatSplit[]
  seatSplitNote: string | null
}

/** An exam as the teacher manages it (`GET /api/teacher/exams`). */
export interface ExamItem extends ExamBase {
  createdAt: string
}

/** An exam as one student sees it (`GET /api/student/exams`). */
export interface StudentExamItem extends ExamBase {
  /** The room from the best-matching seat split, or null when no split names this student. */
  resolvedRoomForMe: string | null
  isPinnedRetake: boolean
  secondsUntilStart: number
}

export interface StudentExamsResponse {
  exams: StudentExamItem[]
  pinnedRetakeSubjects: string[]
}

/** Form state for creating or editing an exam. Date and times are the browser's local time. */
export interface ExamDraft {
  subject: string
  examType: ExamType
  targetScope: string
  /** YYYY-MM-DD */
  date: string
  /** HH:MM */
  startTime: string
  /** HH:MM */
  endTime: string
  primaryRoom: string
  seatSplits: SeatSplit[]
  seatSplitNote: string
}
