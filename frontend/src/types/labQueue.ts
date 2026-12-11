import type { LabGradeStatus } from './labMatrix'

export type QueueTicketStatus = 'waiting' | 'grading' | 'done' | 'cancelled'

/** A running lab of one of the student's subjects in another group. The student may check in and join its queue. */
export interface VisitingLab {
  classId: string
  subject: string
  group: string
  time: string
  room: string | null
  buildingName: string
  targetLat: number
  targetLng: number
  alreadyCheckedIn: boolean
}

export interface VisitingCheckinResult {
  status: string
  distanceMeters: number
}

export interface QueueTicket {
  id: string
  classSessionId: string
  status: QueueTicketStatus
  isMine: boolean
  isMakeupVisit: boolean
  /** Identity, note and attachment are null for other students' tickets. */
  studentId: string | null
  studentName: string | null
  studentGroup: string | null
  note: string | null
  milestoneId: string | null
  milestoneTitle: string | null
  attachmentFileId: string | null
  attachmentDownloadUrl: string | null
  queuePosition: number | null
  estimatedWaitMinutes: number | null
  deferredCount: number
  joinedAt: string
  calledAt: string | null
  completedAt: string | null
}

export interface LabQueueSnapshot {
  classId: string
  currentGrading: QueueTicket | null
  waiting: QueueTicket[]
  recentDone: QueueTicket[]
  avgMinutesPerStudent: number
  myTicket: QueueTicket | null
}

export interface QueueJoinDraft {
  note: string
  milestoneId: string | null
  attachmentFileId: string | null
}

/** Optional grade written to the lab matrix when a queued student is finished. */
export interface QueueGradeDraft {
  milestoneId: string | null
  status: LabGradeStatus
  rawScore: number | null
  penaltyWaived: boolean
  manualPenalty: number | null
  feedback: string
}

export interface QueueCalledEvent {
  ticketId: string
  classSessionId: string
  subject: string
}
