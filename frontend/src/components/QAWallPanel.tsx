import { useEffect, useState } from 'react'
import { useWebSocket } from '../hooks/useWebSocket'
import {
  askQuestion,
  getSubjectArchive,
  listSessionQA,
  moderateQuestion,
  toggleQAUpvote,
} from '../services/qaService'
import type { QAArchiveDay, QAModerationPatch, QAQuestion } from '../types/qa'
import {
  QA_MAX_LENGTH,
  QA_PRIVACY_NOTICE,
  answeredActionLabel,
  canPostQuestion,
  formatArchiveDay,
  formatAskedAt,
  hideActionLabel,
  pinActionLabel,
  questionBadges,
  sortWall,
  validateQuestionBody,
} from '../utils/qa'
import './QAWallPanel.css'

interface Props {
  classId: string
  subject: string
  role: 'student' | 'teacher'
  /** false turns the composer and upvotes off and says why. Leave it out and the server decides. */
  isStudentPresent?: boolean
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The anonymous Q&A wall for one class. Students ask and upvote; teachers answer, pin, reply, and hide. */
export default function QAWallPanel({ classId, subject, role, isStudentPresent }: Props) {
  const isTeacher = role === 'teacher'
  const canPost = canPostQuestion(role, isStudentPresent)

  const [questions, setQuestions] = useState<QAQuestion[]>([])
  const [includeHidden, setIncludeHidden] = useState(false)
  const [draft, setDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [replyDraft, setReplyDraft] = useState<{ id: string; text: string } | null>(null)
  const [showArchive, setShowArchive] = useState(false)
  const [archive, setArchive] = useState<QAArchiveDay[] | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    listSessionQA(classId, { includeHidden: isTeacher && includeHidden, signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted) return
        setQuestions(items)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [classId, isTeacher, includeHidden, reloadTick])

  // Every post, upvote, and moderation change reloads the wall. The server orders it, so the client only renders.
  useWebSocket(`/ws/session/${classId}`, (event) => {
    if (event.type === 'qa.created' || event.type === 'qa.upvoted' || event.type === 'qa.updated') {
      setReloadTick((tick) => tick + 1)
    }
  })

  useEffect(() => {
    if (!showArchive) return
    const controller = new AbortController()
    getSubjectArchive(subject, { signal: controller.signal })
      .then((days) => {
        if (!controller.signal.aborted) setArchive(days)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [showArchive, subject])

  const replaceQuestion = (updated: QAQuestion) =>
    setQuestions((current) => current.map((item) => (item.id === updated.id ? updated : item)))

  const handleAsk = async () => {
    const problem = validateQuestionBody(draft)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await askQuestion(classId, draft)
      setDraft('')
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleUpvote = async (question: QAQuestion) => {
    setBusy(true)
    setError(null)
    try {
      replaceQuestion(await toggleQAUpvote(question.id))
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleModerate = async (question: QAQuestion, patch: QAModerationPatch) => {
    setBusy(true)
    setError(null)
    try {
      await moderateQuestion(question.id, patch)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleSaveReply = async () => {
    if (!replyDraft) return
    const text = replyDraft.text.trim()
    setBusy(true)
    setError(null)
    try {
      await moderateQuestion(replyDraft.id, { teacherReply: text === '' ? null : text })
      setReplyDraft(null)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="qa-wall" aria-label="Anonymous questions">
      <div className="qa-wall-header">
        <h3>Anonymous questions</h3>
        <button className="secondary-button" onClick={() => setShowArchive((value) => !value)} type="button">
          {showArchive ? 'Back to live wall' : 'Past questions'}
        </button>
      </div>

      {error && <p className="error-message" role="alert">{error}</p>}

      {showArchive ? (
        <div className="qa-archive">
          {archive === null && <p className="qa-hint">Loading…</p>}
          {archive !== null && archive.length === 0 && <p className="qa-hint">No questions for {subject} yet.</p>}
          {archive?.map((day) => (
            <div className="qa-archive-day" key={day.sessionDate}>
              <h4>{formatArchiveDay(day.sessionDate)}</h4>
              <ol className="qa-list">
                {sortWall(day.questions).map((question) => (
                  <li className="qa-item" key={question.id}>
                    <span className="qa-count">▲ {question.upvoteCount}</span>
                    <p className="qa-body">{question.body}</p>
                    {question.teacherReply && (
                      <p className="qa-reply">
                        <strong>Teacher:</strong> {question.teacherReply}
                      </p>
                    )}
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      ) : (
        <>
          {!isTeacher && (
            <form
              className="qa-composer"
              onSubmit={(event) => {
                event.preventDefault()
                if (canPost) void handleAsk()
              }}
            >
              <p className="qa-privacy">{QA_PRIVACY_NOTICE}</p>
              {isStudentPresent === false && (
                <p className="qa-banner" role="status">
                  Check in to class to ask or upvote.
                </p>
              )}
              <textarea
                aria-label="Your question"
                disabled={!canPost || busy}
                maxLength={QA_MAX_LENGTH}
                onChange={(event) => setDraft(event.target.value)}
                placeholder="Ask a question about the lesson"
                rows={2}
                value={draft}
              />
              <div className="qa-composer-actions">
                <span className="qa-hint">
                  {draft.trim().length}/{QA_MAX_LENGTH}
                </span>
                <button
                  className="primary-button"
                  disabled={!canPost || busy || validateQuestionBody(draft) !== null}
                  type="submit"
                >
                  Post question
                </button>
              </div>
            </form>
          )}

          {isTeacher && (
            <label className="qa-toggle">
              <input checked={includeHidden} onChange={(event) => setIncludeHidden(event.target.checked)} type="checkbox" />
              Show hidden questions
            </label>
          )}

          <ol className="qa-list">
            {questions.length === 0 && <li className="qa-hint">No questions yet.</li>}
            {sortWall(questions).map((question) => (
              <li className={`qa-item${question.isAnswered ? ' is-answered' : ''}`} key={question.id}>
                {isTeacher ? (
                  <span className="qa-count">▲ {question.upvoteCount}</span>
                ) : (
                  <button
                    aria-pressed={question.hasUpvoted}
                    className={`qa-upvote${question.hasUpvoted ? ' is-voted' : ''}`}
                    disabled={!canPost || busy}
                    onClick={() => void handleUpvote(question)}
                    type="button"
                  >
                    ▲ {question.upvoteCount}
                  </button>
                )}
                <div className="qa-body-block">
                  <p className="qa-body">{question.body}</p>
                  <p className="qa-meta">
                    {formatAskedAt(question.createdAt)}
                    {questionBadges(question).map((badge) => (
                      <span className="qa-badge" key={badge}>
                        {badge}
                      </span>
                    ))}
                  </p>
                  {question.teacherReply && (
                    <p className="qa-reply">
                      <strong>Teacher:</strong> {question.teacherReply}
                    </p>
                  )}
                </div>

                {isTeacher && (
                  <div className="qa-actions">
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => void handleModerate(question, { isAnswered: !question.isAnswered })}
                      type="button"
                    >
                      {answeredActionLabel(question.isAnswered)}
                    </button>
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => void handleModerate(question, { isPinned: !question.isPinned })}
                      type="button"
                    >
                      {pinActionLabel(question.isPinned)}
                    </button>
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => setReplyDraft({ id: question.id, text: question.teacherReply ?? '' })}
                      type="button"
                    >
                      Write reply
                    </button>
                    <button
                      className="secondary-button"
                      disabled={busy}
                      onClick={() => void handleModerate(question, { isHidden: !question.isHidden })}
                      type="button"
                    >
                      {hideActionLabel(question.isHidden)}
                    </button>
                  </div>
                )}

                {isTeacher && replyDraft?.id === question.id && (
                  <form
                    className="qa-reply-form"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void handleSaveReply()
                    }}
                  >
                    <textarea
                      aria-label="Teacher reply"
                      maxLength={500}
                      onChange={(event) => setReplyDraft({ id: question.id, text: event.target.value })}
                      rows={2}
                      value={replyDraft.text}
                    />
                    <div className="qa-composer-actions">
                      <button className="secondary-button" onClick={() => setReplyDraft(null)} type="button">
                        Cancel
                      </button>
                      <button className="primary-button" disabled={busy} type="submit">
                        Save reply
                      </button>
                    </div>
                  </form>
                )}
              </li>
            ))}
          </ol>
        </>
      )}
    </section>
  )
}
