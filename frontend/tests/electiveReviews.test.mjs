import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let rules
let service
let originalFetch

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const INSIGHT_RAW = {
  subject: 'Programare web',
  review_count: 2,
  avg_workload: 3,
  avg_project_heaviness: 4.5,
  avg_quality: 4.4,
  recommend_percent: 50,
  common_exam_formats: ['Project', 'Oral'],
  reviews: [
    {
      verification_badge: 'Teacher-Verified',
      reviewer_year_code: 'IE3',
      workload_rating: 4,
      project_heaviness: 5,
      quality_rating: 5,
      exam_format: 'Project',
      would_recommend: true,
      comment: 'Fun, but the project takes a month.',
      created_at: '2026-12-03T09:00:00Z',
    },
  ],
}

const ELIGIBILITY_RAW = {
  subject: 'Programare web',
  eligible: false,
  badge: null,
  present_count: 1,
  required_count: 3,
  my_review: null,
}

function draft(overrides = {}) {
  return {
    subject: 'Programare web',
    workloadRating: 4,
    projectHeaviness: 3,
    qualityRating: 5,
    examFormat: 'Project',
    wouldRecommend: true,
    comment: '',
    reviewerYearCode: '',
    ...overrides,
  }
}

describe('Elective reviews and peer insights', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/electiveReviews.ts')
    service = await server.ssrLoadModule('/src/services/electiveReviewService.ts')
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('rules', () => {
    it('validates a review the same way the server does', () => {
      assert.equal(rules.validateReviewDraft(draft()), null)
      assert.match(rules.validateReviewDraft(draft({ workloadRating: null })), /from 1 to 5/)
      assert.match(rules.validateReviewDraft(draft({ qualityRating: 6 })), /from 1 to 5/)
      assert.match(rules.validateReviewDraft(draft({ projectHeaviness: 2.5 })), /from 1 to 5/)
      assert.match(rules.validateReviewDraft(draft({ examFormat: '' })), /exam format/)
      assert.match(rules.validateReviewDraft(draft({ comment: 'x'.repeat(801) })), /800/)
    })

    it('builds the snake_case body and turns blank text into null', () => {
      assert.deepEqual(rules.buildReviewBody(draft({ comment: '  Nice  ', reviewerYearCode: ' IE3 ' })), {
        subject: 'Programare web',
        workload_rating: 4,
        project_heaviness: 3,
        quality_rating: 5,
        exam_format: 'Project',
        would_recommend: true,
        comment: 'Nice',
        reviewer_year_code: 'IE3',
      })
      const blank = rules.buildReviewBody(draft({ comment: '   ', reviewerYearCode: '' }))
      assert.equal(blank.comment, null)
      assert.equal(blank.reviewer_year_code, null)
    })

    it('summarises an insight in one line', () => {
      const insight = service.parseElectiveInsight(INSIGHT_RAW)
      assert.equal(
        rules.formatInsightStrip(insight),
        '★ 4.4/5 · Workload 3/5 · Project 4.5/5 · Project exam · 50% recommend (2 reviews)',
      )
      assert.equal(rules.formatInsightStrip(undefined), 'No reviews yet')
      assert.equal(rules.formatInsightStrip({ ...insight, reviewCount: 0, reviews: [] }), 'No reviews yet')
    })

    it('says how far a student is from a review', () => {
      assert.equal(
        rules.eligibilityProgress({ eligible: false, badge: null, presentCount: 1, requiredCount: 3 }),
        '1/3 regular classes attended — attend 2 more classes or ask a teacher to verify you',
      )
      assert.equal(
        rules.eligibilityProgress({ eligible: false, badge: null, presentCount: 2, requiredCount: 3 }),
        '2/3 regular classes attended — attend 1 more class or ask a teacher to verify you',
      )
      assert.equal(
        rules.eligibilityProgress({ eligible: true, badge: 'Teacher-Verified', presentCount: 0, requiredCount: 3 }),
        'Teacher-Verified',
      )
    })

    it('maps badges to a tone and fills the form from an existing review', () => {
      assert.equal(rules.badgeTone('Teacher-Verified'), 'teacher')
      assert.equal(rules.badgeTone('Attendance-Verified'), 'attendance')
      assert.equal(rules.badgeTone(null), 'none')
      const filled = rules.draftFromReview('Programare web', {
        workloadRating: 2,
        projectHeaviness: 1,
        qualityRating: 3,
        examFormat: 'Oral',
        wouldRecommend: false,
        comment: null,
        reviewerYearCode: null,
      })
      assert.equal(filled.comment, '')
      assert.equal(filled.examFormat, 'Oral')
      assert.equal(filled.wouldRecommend, false)
    })
  })

  describe('service parsing and requests', () => {
    it('shows only anonymous fields in a public insight', () => {
      const insight = service.parseElectiveInsight({ ...INSIGHT_RAW, user_id: 'student-1' })
      assert.equal(insight.reviewCount, 2)
      assert.equal(insight.reviews[0].verificationBadge, 'Teacher-Verified')
      assert.equal('userId' in insight, false)
      assert.equal('user_id' in insight.reviews[0], false)
      assert.equal(JSON.stringify(insight).includes('student-1'), false)
    })

    it('reads eligibility and rejects malformed rows', () => {
      const item = service.parseElectiveEligibility(ELIGIBILITY_RAW)
      assert.equal(item.eligible, false)
      assert.equal(item.presentCount, 1)
      assert.equal(item.myReview, null)
      assert.equal(service.parseElectiveEligibility({ eligible: true }), null)
    })

    it('posts the review as snake_case and returns the saved review', async () => {
      let sent = null
      globalThis.fetch = async (_url, init) => {
        sent = JSON.parse(init.body)
        return jsonResponse({
          id: 'r-1',
          subject: 'Programare web',
          verification_badge: 'Attendance-Verified',
          reviewer_year_code: null,
          workload_rating: 4,
          project_heaviness: 3,
          quality_rating: 5,
          exam_format: 'Project',
          would_recommend: true,
          comment: null,
          created_at: '2026-12-03T09:00:00Z',
          updated_at: '2026-12-03T09:00:00Z',
        })
      }
      const saved = await service.submitElectiveReview(draft(), { token: 'student-1' })
      assert.equal(sent.workload_rating, 4)
      assert.equal(saved.id, 'r-1')
      assert.equal(saved.verificationBadge, 'Attendance-Verified')
    })

    it('surfaces the server reason when a student is not verified yet', async () => {
      globalThis.fetch = async () =>
        jsonResponse({ detail: 'Attend at least 3 regular classes of this course, or ask a teacher to verify you' }, 403)
      await assert.rejects(
        () => service.submitElectiveReview(draft(), { token: 'student-1' }),
        /Attend at least 3/,
      )
    })

    it('sends a teacher verification with the optional year only when given', async () => {
      const bodies = []
      globalThis.fetch = async (_url, init) => {
        bodies.push(JSON.parse(init.body))
        return jsonResponse({ student_id: 'student-2', subject: 'Programare web', badge: 'Teacher-Verified' })
      }
      const result = await service.verifyElectiveCompletion(
        { studentId: 'student-2', subject: 'Programare web' },
        { token: 'teacher-1' },
      )
      assert.deepEqual(bodies[0], { student_id: 'student-2', subject: 'Programare web' })
      assert.equal(result.badge, 'Teacher-Verified')
      await service.verifyElectiveCompletion(
        { studentId: 'student-2', subject: 'Programare web', academicYearLabel: ' 2026-2027 ' },
        { token: 'teacher-1' },
      )
      assert.equal(bodies[1].academic_year_label, '2026-2027')
    })

    it('loads the public insights without an Authorization header', async () => {
      let headers = null
      let requested = ''
      globalThis.fetch = async (url, init) => {
        requested = String(url)
        headers = init.headers
        return jsonResponse([INSIGHT_RAW])
      }
      const items = await service.getElectiveInsights({ subject: 'Programare web' })
      assert.equal(items.length, 1)
      assert.equal(requested.endsWith('/api/electives/reviews?subject=Programare%20web'), true)
      assert.equal('Authorization' in headers, false)
    })
  })

  describe('components', () => {
    it('shows the insight strip and hides the reviews until they are asked for', async () => {
      const ElectiveInsight = (await server.ssrLoadModule('/src/components/ElectiveInsight.tsx')).default
      const insight = service.parseElectiveInsight(INSIGHT_RAW)
      const markup = renderToStaticMarkup(React.createElement(ElectiveInsight, { insight }))
      assert.match(markup, /★ 4.4\/5/)
      assert.match(markup, /Read reviews/)
      assert.doesNotMatch(markup, /takes a month/)
    })

    it('shows the empty strip for a course nobody has reviewed', async () => {
      const ElectiveInsight = (await server.ssrLoadModule('/src/components/ElectiveInsight.tsx')).default
      const markup = renderToStaticMarkup(React.createElement(ElectiveInsight, { insight: undefined }))
      assert.match(markup, /No reviews yet/)
      assert.doesNotMatch(markup, /Read reviews/)
    })

    it('lets a teacher verify a student only from the course they teach', async () => {
      const ElectiveVerifyPanel = (await server.ssrLoadModule('/src/components/ElectiveVerifyPanel.tsx')).default
      const markup = renderToStaticMarkup(
        React.createElement(ElectiveVerifyPanel, {
          subject: 'Programare web',
          students: [{ id: 'student-2', name: 'Bob Roe', group: '933/2' }],
        }),
      )
      assert.match(markup, /Verify completed elective/)
      assert.match(markup, /Bob Roe \(933\/2\)/)
      assert.match(markup, /Verify completion/)
    })
  })
})
