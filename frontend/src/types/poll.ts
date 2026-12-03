export type PollMode = 'poll' | 'quiz'
export type PollSelectionMode = 'single_choice' | 'multi_choice'

export interface PollOption {
  id: string
  text: string
  orderIndex: number
  /** 0 while the results are hidden from this viewer. */
  count: number
  percentage: number
  /** Only the teacher, or anyone once the poll is closed, sees which options are correct. */
  isCorrect: boolean | null
}

export interface PollMyResponse {
  selectedOptionIds: string[]
  /** Hidden until the quiz closes. */
  pointsEarned: number | null
  isCorrect: boolean | null
  submittedAt: string
}

export interface Poll {
  id: string
  classSessionId: string
  subject: string
  classType: string | null
  mode: PollMode
  selectionMode: PollSelectionMode
  question: string
  isAnonymous: boolean
  partialCredit: boolean
  maxPoints: number
  status: 'open' | 'closed'
  durationSeconds: number | null
  openedAt: string
  expiresAt: string | null
  closedAt: string | null
  totalResponses: number
  resultsVisible: boolean
  options: PollOption[]
  myResponse: PollMyResponse | null
}

export interface PollResultRow {
  studentName: string
  group: string
  selectedOptionIds: string[]
  pointsEarned: number | null
  isCorrect: boolean | null
  submittedAt: string
}

export interface PollDraft {
  classId: string
  classType: string | null
  mode: PollMode
  selectionMode: PollSelectionMode
  question: string
  options: { text: string; isCorrect: boolean }[]
  isAnonymous: boolean
  partialCredit: boolean
  maxPoints: number
  /** null means the teacher closes the poll manually. */
  durationSeconds: number | null
}

export interface PollOpenedEvent {
  pollId: string
  classSessionId: string
  subject: string
  mode: PollMode
  question: string
  expiresAt: string | null
}
