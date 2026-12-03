/** One anonymous question on a class's Q&A wall. There is no author field: the server never returns one. */
export interface QAQuestion {
  id: string
  classSessionId: string
  subject: string
  body: string
  upvoteCount: number
  isAnswered: boolean
  teacherReply: string | null
  isPinned: boolean
  isHidden: boolean
  /** ISO timestamp, UTC. */
  createdAt: string
  /** For the viewer only. It never says who else voted. */
  hasUpvoted: boolean
}

export interface QAArchiveDay {
  /** YYYY-MM-DD, the day the questions were asked. */
  sessionDate: string
  questions: QAQuestion[]
}

/** Only the fields a teacher is changing. An omitted key is left as it was. */
export interface QAModerationPatch {
  isAnswered?: boolean
  /** null clears the reply. */
  teacherReply?: string | null
  isPinned?: boolean
  isHidden?: boolean
}
