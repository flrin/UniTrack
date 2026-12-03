/** Anonymous review as the public sees it. There is no user id, name, or other identifier. */
export interface PublicElectiveReview {
  verificationBadge: string
  reviewerYearCode: string | null
  workloadRating: number
  projectHeaviness: number
  qualityRating: number
  examFormat: string
  wouldRecommend: boolean
  comment: string | null
  createdAt: string
}

/** Aggregates for one optional course, plus the newest anonymous reviews. */
export interface ElectiveInsight {
  subject: string
  reviewCount: number
  avgWorkload: number | null
  avgProjectHeaviness: number | null
  avgQuality: number | null
  recommendPercent: number | null
  commonExamFormats: string[]
  reviews: PublicElectiveReview[]
}

/** The student's own review. Only the author receives it. */
export interface OwnElectiveReview {
  id: string
  subject: string
  verificationBadge: string
  reviewerYearCode: string | null
  workloadRating: number
  projectHeaviness: number
  qualityRating: number
  examFormat: string
  wouldRecommend: boolean
  comment: string | null
  createdAt: string
  updatedAt: string
}

export interface ElectiveEligibility {
  subject: string
  eligible: boolean
  badge: string | null
  presentCount: number
  requiredCount: number
  myReview: OwnElectiveReview | null
}

export interface ElectiveReviewDraft {
  subject: string
  workloadRating: number | null
  projectHeaviness: number | null
  qualityRating: number | null
  examFormat: string
  wouldRecommend: boolean
  comment: string
  reviewerYearCode: string
}

export interface ElectiveVerifyResult {
  studentId: string
  subject: string
  badge: string
  academicYearLabel: string | null
}
