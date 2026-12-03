import { useState } from 'react'
import type { ElectiveInsight as ElectiveInsightData } from '../types/electiveReview'
import { badgeTone, formatInsightStrip } from '../utils/electiveReviews'
import './ElectiveReviews.css'

interface Props {
  insight: ElectiveInsightData | undefined
}

/** A one-line summary under an optional course, with the anonymous reviews one tap away. */
export default function ElectiveInsight({ insight }: Props) {
  const [open, setOpen] = useState(false)
  const reviews = insight?.reviews ?? []

  return (
    <div className="elective-insight">
      <p className="elective-strip">{formatInsightStrip(insight)}</p>
      {reviews.length > 0 && (
        <>
          <button
            aria-expanded={open}
            className="link-button"
            onClick={() => setOpen((value) => !value)}
            type="button"
          >
            {open ? 'Hide reviews' : 'Read reviews'}
          </button>
          {open && (
            <ul className="elective-reviews">
              {reviews.map((review, index) => (
                <li className="elective-review" key={`${review.createdAt}-${index}`}>
                  <span className={`elective-badge is-${badgeTone(review.verificationBadge)}`}>
                    {review.verificationBadge}
                  </span>
                  <span className="elective-review-meta">
                    {review.examFormat} exam · workload {review.workloadRating}/5 · project {review.projectHeaviness}/5 ·{' '}
                    {review.wouldRecommend ? 'would recommend' : 'would not recommend'}
                  </span>
                  {review.comment && <p className="elective-review-comment">{review.comment}</p>}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  )
}
