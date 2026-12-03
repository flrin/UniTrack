import type { LabGradeStatus } from '../types/labMatrix'
import type { QueueCalledEvent, QueueGradeDraft, QueueJoinDraft, QueueTicket, VisitingLab } from '../types/labQueue'
import { MAX_LAB_POINTS } from './labMatrix'

export const MAX_NOTE_LENGTH = 500

/** Lab class types as the timetable writes them. The backend normalizes the same set to "Laborator". */
export function isLabClassType(value: string | null | undefined): boolean {
  const normalized = (value ?? '').trim().toLowerCase()
  return normalized === 'laborator' || normalized === 'lab'
}

/** Returns an error message, or null when the note can be sent. */
export function validateJoinDraft(draft: QueueJoinDraft): string | null {
  const note = draft.note.trim()
  if (!note) return 'Write a short note so the teacher knows what you are demoing.'
  if (note.length > MAX_NOTE_LENGTH) return `The note can be at most ${MAX_NOTE_LENGTH} characters.`
  return null
}

export function buildJoinBody(draft: QueueJoinDraft): Record<string, string> {
  const body: Record<string, string> = { note: draft.note.trim() }
  if (draft.milestoneId) body.milestone_id = draft.milestoneId
  if (draft.attachmentFileId) body.attachment_file_id = draft.attachmentFileId
  return body
}

/** Returns an error message, or null when the grade can be saved. */
export function validateQueueGradeDraft(draft: QueueGradeDraft, maxPoints?: number): string | null {
  if (draft.rawScore !== null) {
    if (!Number.isFinite(draft.rawScore) || draft.rawScore < 0) return 'The raw score cannot be negative.'
    const limit = maxPoints ?? MAX_LAB_POINTS
    if (draft.rawScore > limit) return `The raw score cannot exceed ${limit}.`
  }
  if (draft.manualPenalty !== null && (!Number.isFinite(draft.manualPenalty) || draft.manualPenalty < 0)) {
    return 'The manual penalty cannot be negative.'
  }
  return null
}

/**
 * The grade to send with "Complete & Call Next". Null means no grade: the teacher finishes without writing one.
 * A grade needs a milestone and either a raw score or a waiver.
 */
export function gradeFromDraft(draft: QueueGradeDraft): QueueGradeDraft | null {
  if (!draft.milestoneId) return null
  if (draft.rawScore === null && !draft.penaltyWaived) return null
  return draft
}

export function buildGradeBody(draft: QueueGradeDraft): Record<string, unknown> {
  return {
    milestone_id: draft.milestoneId,
    status: draft.status as LabGradeStatus,
    raw_score: draft.rawScore,
    penalty_waived: draft.penaltyWaived,
    manual_penalty: draft.penaltyWaived ? null : draft.manualPenalty,
    feedback: draft.feedback.trim() || null,
  }
}

export function formatWaitMinutes(minutes: number | null): string {
  if (minutes === null) return ''
  if (minutes <= 0) return 'Next up'
  return `about ${minutes} min`
}

/** Short status line for one ticket, from the student's or the teacher's point of view. */
export function ticketPositionLabel(ticket: QueueTicket): string {
  if (ticket.status === 'grading') return 'Being graded now'
  if (ticket.queuePosition !== null) return `#${ticket.queuePosition} in queue`
  if (ticket.status === 'done') return 'Finished'
  return 'Left the queue'
}

export function ticketDisplayName(ticket: QueueTicket): string {
  const name = ticket.studentName?.trim() || 'Student'
  return ticket.isMakeupVisit ? `${name} (visitor)` : name
}

export function canLeaveQueue(ticket: QueueTicket | null): boolean {
  return ticket !== null && ticket.isMine && ticket.status === 'waiting'
}

export function truncateNote(note: string | null, max = 90): string {
  if (!note) return ''
  return note.length > max ? `${note.slice(0, max - 1)}…` : note
}

export function visitingCheckinMessage(distanceMeters: number, radiusMeters: number): string {
  return `You are about ${Math.round(distanceMeters)} m from the room. Check-in needs you within ${Math.round(radiusMeters)} m.`
}

export function visitingLabLabel(lab: Pick<VisitingLab, 'subject' | 'group' | 'time'>): string {
  return `${lab.subject} · ${lab.group} · ${lab.time}`
}

export function calledNotification(event: QueueCalledEvent): { title: string; body: string } {
  return {
    title: 'Your turn! Go to the teacher for your lab demo',
    body: `${event.subject} lab demo queue`,
  }
}

export function deferredToastMessage(): string {
  return 'The teacher sent you to the back of the lab demo queue.'
}
