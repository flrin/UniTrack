import type { PollDraft, PollMode, PollOpenedEvent, PollOption } from '../types/poll'

export const MAX_OPTIONS = 8
export const MIN_OPTIONS = 2
export const MAX_QUESTION_LENGTH = 300
export const MAX_OPTION_LENGTH = 200
export const DURATION_CHOICES: ReadonlyArray<{ label: string; seconds: number | null }> = [
  { label: '1 min', seconds: 60 },
  { label: '2 min', seconds: 120 },
  { label: '5 min', seconds: 300 },
  { label: 'Manual close', seconds: null },
]
export const EXTEND_SECONDS = 30

/**
 * The smart default from the plan: a lecture opens as a poll (ungraded), and a seminar or lab as a graded quiz.
 * The teacher can always switch.
 */
export function defaultPollMode(classType: string | null | undefined): PollMode {
  const normalized = (classType ?? '').trim().toLowerCase()
  return normalized === 'curs' || normalized === 'course' || normalized === 'lecture' ? 'poll' : 'quiz'
}

/** Returns an error message, or null when the poll can be opened. Mirrors the server rules. */
export function validatePollDraft(draft: PollDraft): string | null {
  const question = draft.question.trim()
  if (!question) return 'Write the question first.'
  if (question.length > MAX_QUESTION_LENGTH) return `The question can be at most ${MAX_QUESTION_LENGTH} characters.`
  const options = draft.options.map((option) => option.text.trim()).filter((text) => text.length > 0)
  if (options.length < MIN_OPTIONS) return `Add at least ${MIN_OPTIONS} options.`
  if (options.length > MAX_OPTIONS) return `At most ${MAX_OPTIONS} options.`
  if (draft.options.some((option) => option.text.trim().length > MAX_OPTION_LENGTH)) {
    return `An option can be at most ${MAX_OPTION_LENGTH} characters.`
  }
  if (draft.mode === 'quiz') {
    const correct = draft.options.filter((option) => option.isCorrect && option.text.trim()).length
    if (correct < 1) return 'Mark at least one correct option.'
    if (draft.selectionMode === 'single_choice' && correct !== 1) {
      return 'A single-choice quiz has exactly one correct option.'
    }
    if (!(draft.maxPoints > 0)) return 'The quiz needs more than 0 points.'
  }
  return null
}

/** The payload for POST /api/teacher/polls. Blank options are dropped; polls carry no points or answers. */
export function buildPollBody(draft: PollDraft): Record<string, unknown> {
  const isQuiz = draft.mode === 'quiz'
  const options = draft.options
    .filter((option) => option.text.trim().length > 0)
    .map((option) => ({ text: option.text.trim(), is_correct: isQuiz && option.isCorrect }))
  const body: Record<string, unknown> = {
    class_id: draft.classId,
    mode: draft.mode,
    selection_mode: draft.selectionMode,
    question: draft.question.trim(),
    options,
    is_anonymous: isQuiz ? false : draft.isAnonymous,
    partial_credit: isQuiz && draft.selectionMode === 'multi_choice' && draft.partialCredit,
    max_points: isQuiz ? draft.maxPoints : 0,
  }
  if (draft.durationSeconds !== null) body.duration_seconds = draft.durationSeconds
  return body
}

/** Whole seconds left, never negative. */
export function secondsLeft(expiresAt: string | null, nowMs: number): number | null {
  if (!expiresAt) return null
  const expires = Date.parse(expiresAt)
  if (Number.isNaN(expires)) return null
  return Math.max(0, Math.ceil((expires - nowMs) / 1000))
}

export function formatCountdown(seconds: number | null): string {
  if (seconds === null) return 'Open until closed'
  const minutes = Math.floor(seconds / 60)
  const rest = String(seconds % 60).padStart(2, '0')
  return `${minutes}:${rest}`
}

/** Bar width for the live histogram, 0 to 100. */
export function barWidth(option: Pick<PollOption, 'percentage'>): string {
  const clamped = Math.min(100, Math.max(0, option.percentage))
  return `${clamped}%`
}

/** Answer tags for the student's result card. */
export function answerLabel(isCorrect: boolean | null): string {
  if (isCorrect === null) return ''
  return isCorrect ? 'Correct' : 'Not quite'
}

export function selectionHint(selectionMode: string): string {
  return selectionMode === 'multi_choice' ? 'Choose one or more' : 'Choose one'
}

/** Toast and browser notification text for a poll.opened event on the student's user channel. */
export function pollOpenedToast(event: Pick<PollOpenedEvent, 'mode' | 'question'>): { title: string; body: string } {
  const kind = event.mode === 'quiz' ? 'Pop quiz' : 'Poll'
  return { title: `${kind} is open`, body: event.question }
}
