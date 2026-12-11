import { useEffect, useMemo, useState } from 'react'
import { useNow } from '../hooks/useNow'
import { useWebSocket } from '../hooks/useWebSocket'
import { listSessionPolls, respondToPoll } from '../services/pollService'
import type { Poll } from '../types/poll'
import { answerLabel, barWidth, formatCountdown, secondsLeft, selectionHint } from '../utils/polls'
import './PollPanels.css'

interface Props {
  /** The class the student is in right now. */
  classId: string
  /** Bump to reload the polls, for example when a poll.opened event arrives. */
  refreshKey?: number
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Student side of live polls and pop quizzes: answer the open one, then see the result once it closes. */
export default function StudentPollPanel({ classId, refreshKey = 0 }: Props) {
  const now = useNow()
  const [polls, setPolls] = useState<Poll[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [pickedPollId, setPickedPollId] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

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
  }, [classId, refreshKey, reloadTick])

  useWebSocket(`/ws/session/${classId}`, (event) => {
    if (event.type === 'poll.opened' || event.type === 'poll.tally' || event.type === 'poll.closed') {
      setReloadTick((tick) => tick + 1)
    }
  })

  const open = useMemo(() => polls.find((poll) => poll.status === 'open') ?? null, [polls])
  const latestClosed = useMemo(() => polls.find((poll) => poll.status === 'closed') ?? null, [polls])

  // A new poll starts with an empty selection.
  useEffect(() => {
    if (open && open.id !== pickedPollId) {
      setPicked([])
      setPickedPollId(open.id)
    }
  }, [open, pickedPollId])

  const toggle = (optionId: string) => {
    if (!open) return
    if (open.selectionMode === 'single_choice') {
      setPicked([optionId])
      return
    }
    setPicked((current) =>
      current.includes(optionId) ? current.filter((id) => id !== optionId) : [...current, optionId],
    )
  }

  const submit = async () => {
    if (!open || picked.length === 0) return
    setBusy(true)
    setError(null)
    try {
      await respondToPoll(open.id, picked)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
      setReloadTick((tick) => tick + 1)
    } finally {
      setBusy(false)
    }
  }

  if (!open && !latestClosed) {
    return (
      <div className="poll-panel student-poll">
        {error && <p className="error-message" role="alert">{error}</p>}
        <p className="poll-hint">No live poll or quiz right now. You will be notified when one opens.</p>
      </div>
    )
  }

  return (
    <div className="poll-panel student-poll">
      {error && <p className="error-message" role="alert">{error}</p>}

      {open && !open.myResponse && (
        <div className="poll-live-card">
          <p className="poll-live-kind">
            {open.mode === 'quiz' ? 'Pop quiz' : 'Poll'} · {selectionHint(open.selectionMode)}
          </p>
          <p className="poll-live-question">{open.question}</p>
          <p className="poll-countdown" aria-live="polite">
            {formatCountdown(secondsLeft(open.expiresAt, now))}
          </p>
          <div className="poll-choices">
            {open.options.map((option) => {
              const checked = picked.includes(option.id)
              return (
                <label className={`poll-choice${checked ? ' is-selected' : ''}`} key={option.id}>
                  <input
                    checked={checked}
                    name={`poll-${open.id}`}
                    onChange={() => toggle(option.id)}
                    type={open.selectionMode === 'single_choice' ? 'radio' : 'checkbox'}
                  />
                  <span>{option.text}</span>
                </label>
              )
            })}
          </div>
          <button className="primary-button" disabled={busy || picked.length === 0} onClick={submit} type="button">
            Submit answer
          </button>
        </div>
      )}

      {open && open.myResponse && (
        <div className="poll-live-card">
          <p className="poll-live-question">{open.question}</p>
          <p className="poll-hint">Submitted! Results will appear when the teacher closes it.</p>
        </div>
      )}

      {!open && latestClosed && (
        <div className="poll-live-card">
          <p className="poll-live-kind">
            {latestClosed.mode === 'quiz' ? 'Pop quiz results' : 'Poll results'}
          </p>
          <p className="poll-live-question">{latestClosed.question}</p>
          {latestClosed.mode === 'quiz' && latestClosed.myResponse && latestClosed.myResponse.pointsEarned !== null && (
            <p className="poll-score">
              You scored {latestClosed.myResponse.pointsEarned} / {latestClosed.maxPoints}
              {' · '}
              {answerLabel(latestClosed.myResponse.isCorrect)}
            </p>
          )}
          {latestClosed.mode === 'quiz' && !latestClosed.myResponse && (
            <p className="poll-hint">You did not answer this one.</p>
          )}
          {latestClosed.resultsVisible && (
            <ul className="poll-histogram">
              {latestClosed.options.map((option) => (
                <li key={option.id}>
                  <span className="poll-histogram-label">
                    {option.text}
                    {option.isCorrect && <em> ✓</em>}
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
          )}
        </div>
      )}
    </div>
  )
}
