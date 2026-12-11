import { useEffect, useState } from 'react'
import { useNow } from '../hooks/useNow'
import { useWebSocket } from '../hooks/useWebSocket'
import {
  closePoll,
  createPoll,
  extendPoll,
  getPollResults,
  listSessionPolls,
} from '../services/pollService'
import type { Poll, PollDraft, PollMode, PollResultRow, PollSelectionMode } from '../types/poll'
import {
  DURATION_CHOICES,
  EXTEND_SECONDS,
  MAX_OPTIONS,
  MIN_OPTIONS,
  barWidth,
  defaultPollMode,
  formatCountdown,
  secondsLeft,
  validatePollDraft,
} from '../utils/polls'
import './PollPanels.css'

interface Props {
  classId: string
  classType: string | null
}

function blankDraft(classId: string, classType: string | null): PollDraft {
  return {
    classId,
    classType,
    mode: defaultPollMode(classType),
    selectionMode: 'single_choice',
    question: '',
    options: Array.from({ length: MIN_OPTIONS }, () => ({ text: '', isCorrect: false })),
    isAnonymous: true,
    partialCredit: false,
    maxPoints: 1,
    durationSeconds: 120,
  }
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Teacher side of live polls and pop quizzes: open one, watch the live histogram, extend or close it. */
export default function TeacherPollPanel({ classId, classType }: Props) {
  const now = useNow()
  const [polls, setPolls] = useState<Poll[]>([])
  const [draft, setDraft] = useState<PollDraft>(() => blankDraft(classId, classType))
  const [showForm, setShowForm] = useState(false)
  const [reloadTick, setReloadTick] = useState(0)
  const [expandedResults, setExpandedResults] = useState<{ pollId: string; rows: PollResultRow[] } | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Changing the class resets the form to that class's smart default.
  useEffect(() => {
    setDraft(blankDraft(classId, classType))
  }, [classId, classType])

  useEffect(() => {
    const controller = new AbortController()
    listSessionPolls(classId, { signal: controller.signal })
      .then((items) => {
        if (controller.signal.aborted) return
        setPolls(items)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [classId, reloadTick])

  // Every tally and open/close event refreshes the list, which carries the live counts for the teacher.
  useWebSocket(`/ws/session/${classId}`, (event) => {
    if (event.type === 'poll.tally' || event.type === 'poll.opened' || event.type === 'poll.closed') {
      setReloadTick((tick) => tick + 1)
    }
  })

  const open = polls.find((poll) => poll.status === 'open') ?? null

  const updateDraft = (patch: Partial<PollDraft>) => setDraft((current) => ({ ...current, ...patch }))

  const setModeFromDraft = (mode: PollMode) => updateDraft({ mode, maxPoints: mode === 'quiz' ? draft.maxPoints || 1 : 0 })

  const handleCreate = async () => {
    const problem = validatePollDraft(draft)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await createPoll(draft)
      setShowForm(false)
      setDraft(blankDraft(classId, classType))
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleExtend = async (pollId: string) => {
    setBusy(true)
    setError(null)
    try {
      await extendPoll(pollId, EXTEND_SECONDS)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const handleClose = async (pollId: string) => {
    setBusy(true)
    setError(null)
    try {
      await closePoll(pollId)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const toggleResults = async (poll: Poll) => {
    if (expandedResults?.pollId === poll.id) {
      setExpandedResults(null)
      return
    }
    try {
      const { responses } = await getPollResults(poll.id)
      setExpandedResults({ pollId: poll.id, rows: responses })
    } catch (err: unknown) {
      setError(errorText(err))
    }
  }

  const updateOption = (index: number, patch: Partial<{ text: string; isCorrect: boolean }>) => {
    setDraft((current) => ({
      ...current,
      options: current.options.map((option, i) => (i === index ? { ...option, ...patch } : option)),
    }))
  }

  return (
    <section className="poll-panel teacher-poll" aria-label="Live polls and quizzes">
      <div className="poll-panel-header">
        <h3>Live poll or quiz</h3>
        {!open && (
          <button className="primary-button" onClick={() => setShowForm((value) => !value)} type="button">
            {showForm ? 'Cancel' : 'New poll or quiz'}
          </button>
        )}
      </div>

      {error && <p className="error-message" role="alert">{error}</p>}

      {showForm && !open && (
        <div className="poll-form">
          <div className="poll-mode-switch" role="radiogroup" aria-label="Mode">
            <label>
              <input
                checked={draft.mode === 'poll'}
                name="poll-mode"
                onChange={() => setModeFromDraft('poll')}
                type="radio"
              />
              Poll (ungraded)
            </label>
            <label>
              <input
                checked={draft.mode === 'quiz'}
                name="poll-mode"
                onChange={() => setModeFromDraft('quiz')}
                type="radio"
              />
              Pop quiz (graded)
            </label>
          </div>

          <label className="poll-field">
            <span>Question</span>
            <input
              maxLength={300}
              onChange={(event) => updateDraft({ question: event.target.value })}
              type="text"
              value={draft.question}
            />
          </label>

          <div className="poll-options">
            {draft.options.map((option, index) => (
              <div className="poll-option-row" key={index}>
                <input
                  aria-label={`Option ${index + 1}`}
                  maxLength={200}
                  onChange={(event) => updateOption(index, { text: event.target.value })}
                  placeholder={`Option ${index + 1}`}
                  type="text"
                  value={option.text}
                />
                {draft.mode === 'quiz' && (
                  <label className="poll-correct">
                    <input
                      checked={option.isCorrect}
                      onChange={(event) => {
                        const checked = event.target.checked
                        setDraft((current) => ({
                          ...current,
                          options: current.options.map((item, i) =>
                            current.selectionMode === 'single_choice' && checked
                              ? { ...item, isCorrect: i === index }
                              : i === index
                                ? { ...item, isCorrect: checked }
                                : item,
                          ),
                        }))
                      }}
                      type="checkbox"
                    />
                    Correct
                  </label>
                )}
                {draft.options.length > MIN_OPTIONS && (
                  <button
                    className="secondary-button"
                    onClick={() =>
                      updateDraft({ options: draft.options.filter((_, i) => i !== index) })
                    }
                    type="button"
                  >
                    Remove
                  </button>
                )}
              </div>
            ))}
            {draft.options.length < MAX_OPTIONS && (
              <button
                className="secondary-button"
                onClick={() => updateDraft({ options: [...draft.options, { text: '', isCorrect: false }] })}
                type="button"
              >
                + Add option
              </button>
            )}
          </div>

          <div className="poll-settings">
            <label>
              <span>Selection</span>
              <select
                onChange={(event) => updateDraft({ selectionMode: event.target.value as PollSelectionMode })}
                value={draft.selectionMode}
              >
                <option value="single_choice">Single choice</option>
                <option value="multi_choice">Multiple choice</option>
              </select>
            </label>
            <label>
              <span>Timer</span>
              <select
                onChange={(event) => {
                  const choice = DURATION_CHOICES[Number(event.target.value)]
                  updateDraft({ durationSeconds: choice?.seconds ?? null })
                }}
                value={String(DURATION_CHOICES.findIndex((choice) => choice.seconds === draft.durationSeconds))}
              >
                {DURATION_CHOICES.map((choice, index) => (
                  <option key={choice.label} value={index}>
                    {choice.label}
                  </option>
                ))}
              </select>
            </label>
            {draft.mode === 'poll' && (
              <label className="poll-checkbox">
                <input
                  checked={draft.isAnonymous}
                  onChange={(event) => updateDraft({ isAnonymous: event.target.checked })}
                  type="checkbox"
                />
                Anonymous answers
              </label>
            )}
            {draft.mode === 'quiz' && (
              <>
                <label>
                  <span>Points</span>
                  <input
                    min={0.5}
                    onChange={(event) => updateDraft({ maxPoints: Number(event.target.value) })}
                    step={0.5}
                    type="number"
                    value={draft.maxPoints}
                  />
                </label>
                {draft.selectionMode === 'multi_choice' && (
                  <label className="poll-checkbox">
                    <input
                      checked={draft.partialCredit}
                      onChange={(event) => updateDraft({ partialCredit: event.target.checked })}
                      type="checkbox"
                    />
                    Partial credit
                  </label>
                )}
              </>
            )}
          </div>

          <p className="poll-hint">
            {draft.mode === 'quiz'
              ? 'Pop quizzes are never anonymous. Answers and scores are shown once you close the quiz.'
              : 'Polls are ungraded. Students see the live counts.'}
          </p>
          <button className="primary-button" disabled={busy} onClick={handleCreate} type="button">
            Open to students
          </button>
        </div>
      )}

      {open && (
        <div className="poll-live-card">
          <p className="poll-live-kind">
            {open.mode === 'quiz' ? 'Pop quiz' : 'Poll'} · {open.totalResponses} answered
          </p>
          <p className="poll-live-question">{open.question}</p>
          <p className="poll-countdown" aria-live="polite">
            {formatCountdown(secondsLeft(open.expiresAt, now))}
          </p>
          <ul className="poll-histogram">
            {open.options.map((option) => (
              <li key={option.id}>
                <span className="poll-histogram-label">
                  {option.text}
                  {open.mode === 'quiz' && option.isCorrect && <em> ✓</em>}
                </span>
                <span className="poll-bar-track">
                  <span className="poll-bar-fill" style={{ width: barWidth(option) }} />
                </span>
                <span className="poll-histogram-count">
                  {option.count} · {Math.round(option.percentage)}%
                </span>
              </li>
            ))}
          </ul>
          <div className="poll-actions">
            {open.durationSeconds !== null && (
              <button className="secondary-button" disabled={busy} onClick={() => handleExtend(open.id)} type="button">
                +{EXTEND_SECONDS}s
              </button>
            )}
            <button className="primary-button" disabled={busy} onClick={() => handleClose(open.id)} type="button">
              Close now
            </button>
          </div>
        </div>
      )}

      {polls.length > 0 && (
        <ul className="poll-history">
          {polls
            .filter((poll) => poll.status === 'closed')
            .slice(0, 5)
            .map((poll) => (
              <li key={poll.id}>
                <div className="poll-history-row">
                  <span>
                    {poll.mode === 'quiz' ? 'Quiz' : 'Poll'}: {poll.question} · {poll.totalResponses} answered
                  </span>
                  {poll.mode === 'quiz' && (
                    <button className="secondary-button" onClick={() => void toggleResults(poll)} type="button">
                      {expandedResults?.pollId === poll.id ? 'Hide scores' : 'Scores'}
                    </button>
                  )}
                </div>
                {expandedResults?.pollId === poll.id && (
                  <table className="poll-results">
                    <thead>
                      <tr>
                        <th>Student</th>
                        <th>Group</th>
                        <th>Points</th>
                      </tr>
                    </thead>
                    <tbody>
                      {expandedResults.rows.length === 0 && (
                        <tr>
                          <td colSpan={3}>No answers yet.</td>
                        </tr>
                      )}
                      {expandedResults.rows.map((row, index) => (
                        <tr key={`${row.studentName}-${index}`}>
                          <td>{row.studentName}</td>
                          <td>{row.group}</td>
                          <td>{row.pointsEarned ?? '—'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </li>
            ))}
        </ul>
      )}
    </section>
  )
}
