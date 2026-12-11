import { useEffect, useState } from 'react'
import { getAuthToken } from '../services/apiClient'
import { getElectiveEligibility, submitElectiveReview } from '../services/electiveReviewService'
import type { ElectiveEligibility, ElectiveReviewDraft } from '../types/electiveReview'
import {
  ELECTIVE_COMMENT_MAX,
  ELECTIVE_EXAM_FORMATS,
  RATING_CHOICES,
  badgeTone,
  draftFromReview,
  eligibilityProgress,
  emptyReviewDraft,
  validateReviewDraft,
} from '../utils/electiveReviews'
import './ElectiveReviews.css'

const RATING_FIELDS: ReadonlyArray<{ key: 'workloadRating' | 'projectHeaviness' | 'qualityRating'; label: string }> = [
  { key: 'workloadRating', label: 'Workload (1 light · 5 heavy)' },
  { key: 'projectHeaviness', label: 'Project heaviness (1 none · 5 major)' },
  { key: 'qualityRating', label: 'Quality (1 poor · 5 excellent)' },
]

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** The student's electives: write or edit a review of an unlocked course, or see the progress toward one. */
export default function ElectiveReviewsPanel() {
  const hasToken = Boolean(getAuthToken())
  const [items, setItems] = useState<ElectiveEligibility[]>([])
  const [editing, setEditing] = useState<ElectiveReviewDraft | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [reloadTick, setReloadTick] = useState(0)

  useEffect(() => {
    if (!hasToken) return
    const controller = new AbortController()
    getElectiveEligibility({ signal: controller.signal })
      .then((list) => {
        if (controller.signal.aborted) return
        setItems(list)
        setError(null)
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setError(errorText(err))
      })
    return () => controller.abort()
  }, [hasToken, reloadTick])

  if (!hasToken) {
    return <p className="elective-hint">Sign in with your student ID to review your electives.</p>
  }

  const handleSave = async () => {
    if (!editing) return
    const problem = validateReviewDraft(editing)
    if (problem) {
      setError(problem)
      return
    }
    setBusy(true)
    setError(null)
    try {
      await submitElectiveReview(editing)
      setEditing(null)
      setReloadTick((tick) => tick + 1)
    } catch (err: unknown) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  const updateDraft = (patch: Partial<ElectiveReviewDraft>) =>
    setEditing((current) => (current ? { ...current, ...patch } : current))

  return (
    <div className="elective-panel">
      {error && <p className="error-message" role="alert">{error}</p>}
      {items.length === 0 && !error && (
        <p className="elective-hint">Add an optional course to your schedule to review it here.</p>
      )}

      <ul className="elective-list">
        {items.map((item) => {
          const tone = badgeTone(item.badge)
          const isEditing = editing?.subject === item.subject
          return (
            <li className="elective-item" key={item.subject}>
              <div className="elective-item-head">
                <strong>{item.subject}</strong>
                <span className={`elective-pill is-${item.eligible ? tone : 'locked'}`}>
                  {eligibilityProgress(item)}
                </span>
              </div>

              {item.eligible && !isEditing && (
                <button
                  className="secondary-button"
                  onClick={() =>
                    setEditing(
                      item.myReview ? draftFromReview(item.subject, item.myReview) : emptyReviewDraft(item.subject),
                    )
                  }
                  type="button"
                >
                  {item.myReview ? 'Edit review' : 'Write review'}
                </button>
              )}

              {isEditing && editing && (
                <form
                  className="elective-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void handleSave()
                  }}
                >
                  <p className="elective-hint">
                    Your review is anonymous. Don't write your name in the comment.
                  </p>
                  {RATING_FIELDS.map((field) => (
                    <fieldset className="elective-rating" key={field.key}>
                      <legend>{field.label}</legend>
                      <div className="elective-rating-choices">
                        {RATING_CHOICES.map((value) => (
                          <button
                            aria-pressed={editing[field.key] === value}
                            className={`elective-rating-pill${editing[field.key] === value ? ' is-selected' : ''}`}
                            key={value}
                            onClick={() => updateDraft({ [field.key]: value })}
                            type="button"
                          >
                            {value}
                          </button>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                  <label className="elective-field">
                    <span>Exam format</span>
                    <select onChange={(event) => updateDraft({ examFormat: event.target.value })} value={editing.examFormat}>
                      <option value="">Choose…</option>
                      {ELECTIVE_EXAM_FORMATS.map((format) => (
                        <option key={format} value={format}>
                          {format}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="elective-check">
                    <input
                      checked={editing.wouldRecommend}
                      onChange={(event) => updateDraft({ wouldRecommend: event.target.checked })}
                      type="checkbox"
                    />
                    I would recommend this course
                  </label>
                  <label className="elective-field">
                    <span>Comment (optional, {ELECTIVE_COMMENT_MAX} characters max)</span>
                    <textarea
                      maxLength={ELECTIVE_COMMENT_MAX}
                      onChange={(event) => updateDraft({ comment: event.target.value })}
                      rows={3}
                      value={editing.comment}
                    />
                  </label>
                  <div className="elective-form-actions">
                    <button className="secondary-button" onClick={() => setEditing(null)} type="button">
                      Cancel
                    </button>
                    <button className="primary-button" disabled={busy} type="submit">
                      Save review
                    </button>
                  </div>
                </form>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
