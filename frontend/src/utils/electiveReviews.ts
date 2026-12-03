import type { ElectiveEligibility, ElectiveInsight, ElectiveReviewDraft } from '../types/electiveReview'

export const ELECTIVE_EXAM_FORMATS = ['Written', 'Oral', 'Project', 'Continuous', 'Mixed'] as const
export const ELECTIVE_COMMENT_MAX = 800
export const RATING_CHOICES: readonly number[] = [1, 2, 3, 4, 5]

export function emptyReviewDraft(subject: string): ElectiveReviewDraft {
  return {
    subject,
    workloadRating: null,
    projectHeaviness: null,
    qualityRating: null,
    examFormat: '',
    wouldRecommend: true,
    comment: '',
    reviewerYearCode: '',
  }
}

/** A draft from an existing review, so the form opens filled in for an edit. */
export function draftFromReview(subject: string, review: {
  workloadRating: number
  projectHeaviness: number
  qualityRating: number
  examFormat: string
  wouldRecommend: boolean
  comment: string | null
  reviewerYearCode: string | null
}): ElectiveReviewDraft {
  return {
    subject,
    workloadRating: review.workloadRating,
    projectHeaviness: review.projectHeaviness,
    qualityRating: review.qualityRating,
    examFormat: review.examFormat,
    wouldRecommend: review.wouldRecommend,
    comment: review.comment ?? '',
    reviewerYearCode: review.reviewerYearCode ?? '',
  }
}

const isRating = (value: number | null): value is number =>
  value !== null && Number.isInteger(value) && value >= 1 && value <= 5

/** Returns an error message, or null when the review can be sent. Mirrors the server rules. */
export function validateReviewDraft(draft: ElectiveReviewDraft): string | null {
  if (!isRating(draft.workloadRating) || !isRating(draft.projectHeaviness) || !isRating(draft.qualityRating)) {
    return 'Rate workload, project heaviness, and quality from 1 to 5.'
  }
  if (!(ELECTIVE_EXAM_FORMATS as readonly string[]).includes(draft.examFormat)) {
    return 'Choose the exam format.'
  }
  if (draft.comment.trim().length > ELECTIVE_COMMENT_MAX) {
    return `A comment can have at most ${ELECTIVE_COMMENT_MAX} characters.`
  }
  return null
}

/** The payload for POST /api/student/electives/reviews. Blank text becomes null. */
export function buildReviewBody(draft: ElectiveReviewDraft): Record<string, unknown> {
  const comment = draft.comment.trim()
  const cohort = draft.reviewerYearCode.trim()
  return {
    subject: draft.subject,
    workload_rating: draft.workloadRating,
    project_heaviness: draft.projectHeaviness,
    quality_rating: draft.qualityRating,
    exam_format: draft.examFormat,
    would_recommend: draft.wouldRecommend,
    comment: comment === '' ? null : comment,
    reviewer_year_code: cohort === '' ? null : cohort,
  }
}

/** The one-line summary shown next to each optional course. */
export function formatInsightStrip(insight: ElectiveInsight | undefined): string {
  if (!insight || insight.reviewCount === 0) return 'No reviews yet'
  const parts: string[] = []
  if (insight.avgQuality !== null) parts.push(`★ ${insight.avgQuality}/5`)
  if (insight.avgWorkload !== null) parts.push(`Workload ${insight.avgWorkload}/5`)
  if (insight.avgProjectHeaviness !== null) parts.push(`Project ${insight.avgProjectHeaviness}/5`)
  if (insight.commonExamFormats.length > 0) parts.push(`${insight.commonExamFormats[0]} exam`)
  if (insight.recommendPercent !== null) parts.push(`${Math.round(insight.recommendPercent)}% recommend`)
  const reviews = insight.reviewCount === 1 ? '1 review' : `${insight.reviewCount} reviews`
  return `${parts.join(' · ')} (${reviews})`
}

/** The CSS modifier for a verification badge. */
export function badgeTone(badge: string | null): 'attendance' | 'teacher' | 'none' {
  if (badge === 'Teacher-Verified') return 'teacher'
  if (badge === 'Attendance-Verified') return 'attendance'
  return 'none'
}

/** Progress toward a review, or the badge when the course is already unlocked. */
export function eligibilityProgress(item: Pick<ElectiveEligibility, 'eligible' | 'badge' | 'presentCount' | 'requiredCount'>): string {
  if (item.eligible) return item.badge ?? 'Verified'
  const remaining = Math.max(0, item.requiredCount - item.presentCount)
  const more = remaining === 1 ? '1 more class' : `${remaining} more classes`
  return `${item.presentCount}/${item.requiredCount} regular classes attended — attend ${more} or ask a teacher to verify you`
}
