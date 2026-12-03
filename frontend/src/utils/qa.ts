import type { QAQuestion } from '../types/qa'

export const QA_MIN_LENGTH = 3
export const QA_MAX_LENGTH = 500
export const QA_PRIVACY_NOTICE = '100% Anonymous. Your name is never saved or shown to peers or instructors.'

/** Returns an error message, or null when the question can be posted. Mirrors the server rules. */
export function validateQuestionBody(text: string): string | null {
  const cleaned = text.trim()
  if (cleaned.length < QA_MIN_LENGTH) return `A question needs at least ${QA_MIN_LENGTH} characters.`
  if (cleaned.length > QA_MAX_LENGTH) return `A question can have at most ${QA_MAX_LENGTH} characters.`
  return null
}

/**
 * The wall's order, mirroring the server: pinned first, then unanswered, then the most upvoted, then the newest.
 * Returns a new array, so the input stays as it was.
 */
export function sortWall(questions: QAQuestion[]): QAQuestion[] {
  return [...questions].sort((a, b) => {
    if (a.isPinned !== b.isPinned) return a.isPinned ? -1 : 1
    if (a.isAnswered !== b.isAnswered) return a.isAnswered ? 1 : -1
    if (a.upvoteCount !== b.upvoteCount) return b.upvoteCount - a.upvoteCount
    return Date.parse(b.createdAt) - Date.parse(a.createdAt)
  })
}

/** Status words shown on a question. Teachers see the same words; students see the pinned and answered ones too. */
export function questionBadges(question: Pick<QAQuestion, 'isPinned' | 'isAnswered' | 'isHidden'>): string[] {
  const badges: string[] = []
  if (question.isPinned) badges.push('Pinned')
  if (question.isAnswered) badges.push('Answered')
  if (question.isHidden) badges.push('Hidden')
  return badges
}

export function formatAskedAt(createdAt: string): string {
  const date = new Date(createdAt)
  if (Number.isNaN(date.getTime())) return ''
  return date.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
}

/** Heading for one day of the archive, from a YYYY-MM-DD string. */
export function formatArchiveDay(sessionDate: string): string {
  const date = new Date(`${sessionDate}T00:00:00`)
  if (Number.isNaN(date.getTime())) return sessionDate
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' })
}

export function answeredActionLabel(isAnswered: boolean): string {
  return isAnswered ? 'Mark unanswered' : 'Mark answered'
}

export function pinActionLabel(isPinned: boolean): string {
  return isPinned ? 'Unpin' : 'Pin'
}

export function hideActionLabel(isHidden: boolean): string {
  return isHidden ? 'Show again' : 'Hide / Remove'
}

/** The composer is off for a student who is not checked in as Present. Teachers never post. */
export function canPostQuestion(role: 'student' | 'teacher', isStudentPresent: boolean | undefined): boolean {
  return role === 'student' && isStudentPresent !== false
}
