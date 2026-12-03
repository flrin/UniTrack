import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let rules
let service
let originalFetch
let storage

const MILESTONE = {
  id: 'm-1',
  subject: 'Baze de date',
  group_scope: '933/1',
  order_index: 1,
  title: 'Lab 1',
  max_points: 10,
  due_week: 4,
  penalty_per_week: 1.5,
  max_penalty: null,
}

const GRADE_LATE = {
  id: 'g-1',
  milestone_id: 'm-1',
  student_id: 'student-1',
  status: 'completed',
  raw_score: 10,
  submitted_week: 6,
  due_week: 4,
  weeks_late: 2,
  penalty_applied: 3,
  penalty_waived: false,
  penalty_source: 'auto',
  manual_penalty: null,
  final_score: 7,
  feedback: 'Clean code',
  graded_by_teacher_id: 'teacher-1',
  updated_at: '2026-11-09T12:00:00Z',
}

const MATRIX = {
  subject: 'Baze de date',
  group_scope: '933/1',
  current_teaching_week: 6,
  milestones: [MILESTONE],
  rows: [
    {
      student_id: 'student-1',
      student_name: 'Alice Doe',
      group: '933/1',
      total_score: 7,
      max_possible_score: 10,
      grades_by_milestone: { 'm-1': GRADE_LATE },
    },
    {
      student_id: 'student-3',
      student_name: 'Carol Vale',
      group: '933/1',
      total_score: 0,
      max_possible_score: 10,
      grades_by_milestone: {},
    },
  ],
}

const STUDENT_PROGRESS = {
  subject: 'Baze de date',
  completed_count: 1,
  milestone_count: 7,
  total_score: 7,
  max_possible_score: 70,
  milestones: [
    { milestone: MILESTONE, grade: GRADE_LATE },
    { milestone: { ...MILESTONE, id: 'm-2', title: 'Lab 2', due_week: 6 }, grade: null },
  ],
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Lab milestone matrix: rules, services and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/labMatrix.ts')
    service = await server.ssrLoadModule('/src/services/labMatrixService.ts')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('penalty preview and labels', () => {
    it('mirrors the server rule: late weeks times the rate, capped', () => {
      const late = rules.previewPenalty(MILESTONE, {
        raw_score: 10,
        submitted_week: 6,
        penalty_waived: false,
        manual_penalty: null,
      })
      assert.deepEqual(late, { weeksLate: 2, penalty: 3, finalScore: 7 })

      const capped = rules.previewPenalty(
        { ...MILESTONE, max_penalty: 2 },
        { raw_score: 10, submitted_week: 6, penalty_waived: false, manual_penalty: null },
      )
      assert.equal(capped.penalty, 2)
      assert.equal(capped.finalScore, 8)
    })

    it('lets a waiver and a manual value override the rule', () => {
      const waived = rules.previewPenalty(MILESTONE, {
        raw_score: 10,
        submitted_week: 6,
        penalty_waived: true,
        manual_penalty: 5,
      })
      assert.deepEqual(waived, { weeksLate: 2, penalty: 0, finalScore: 10 })

      const manual = rules.previewPenalty(MILESTONE, {
        raw_score: 10,
        submitted_week: 6,
        penalty_waived: false,
        manual_penalty: 1,
      })
      assert.equal(manual.penalty, 1)
      assert.equal(manual.finalScore, 9)
    })

    it('has no final score without a raw score and never goes negative', () => {
      const none = rules.previewPenalty(MILESTONE, {
        raw_score: null,
        submitted_week: 6,
        penalty_waived: false,
        manual_penalty: null,
      })
      assert.equal(none.finalScore, null)

      const floor = rules.previewPenalty(MILESTONE, {
        raw_score: 1,
        submitted_week: 12,
        penalty_waived: false,
        manual_penalty: null,
      })
      assert.equal(floor.finalScore, 0)
    })

    it('writes cell labels for graded, late, waived, and open cells', () => {
      assert.equal(rules.gradeCellLabel(undefined, 10), 'Not graded')
      assert.equal(rules.gradeCellLabel(GRADE_LATE, 10), '7/10 (-3 late)')
      assert.equal(rules.gradeCellLabel({ ...GRADE_LATE, penalty_waived: true, penalty_applied: 0, final_score: 10 }, 10), '10/10 (waived)')
      assert.equal(rules.gradeCellLabel({ ...GRADE_LATE, final_score: null, status: 'in_progress' }, 10), 'In progress')
      assert.equal(rules.gradeCellLabel({ ...GRADE_LATE, penalty_applied: 0, weeks_late: 0, final_score: 10 }, 10), '10/10')
    })

    it('describes the penalty in words', () => {
      assert.equal(rules.penaltyPreviewText({ weeksLate: 2, penalty: 3, finalScore: 7 }, false), '2 weeks late -> -3 pts')
      assert.equal(rules.penaltyPreviewText({ weeksLate: 1, penalty: 1.5, finalScore: 8.5 }, false), '1 week late -> -1.5 pts')
      assert.equal(rules.penaltyPreviewText({ weeksLate: 0, penalty: 0, finalScore: 10 }, false), 'On time, no penalty')
      assert.equal(rules.penaltyPreviewText({ weeksLate: 2, penalty: 0, finalScore: 10 }, true), 'Penalty waived')
    })
  })

  describe('validation', () => {
    const draft = (overrides = {}) => ({
      milestone_id: 'm-1',
      student_id: 'student-1',
      status: 'completed',
      raw_score: 8,
      submitted_week: 3,
      penalty_waived: false,
      manual_penalty: null,
      feedback: '',
      ...overrides,
    })

    it('rejects scores above the maximum and negative penalties', () => {
      assert.equal(rules.validateGradeDraft(draft({ raw_score: 11 }), MILESTONE).ok, false)
      assert.equal(rules.validateGradeDraft(draft({ raw_score: -1 }), MILESTONE).ok, false)
      assert.equal(rules.validateGradeDraft(draft({ manual_penalty: -2 }), MILESTONE).ok, false)
      assert.equal(rules.validateGradeDraft(draft({ submitted_week: 2.5 }), MILESTONE).ok, false)
      assert.equal(rules.validateGradeDraft(draft({ raw_score: NaN }), MILESTONE).ok, false)
    })

    it('accepts a normal grade', () => {
      assert.deepEqual(rules.validateGradeDraft(draft(), MILESTONE), { ok: true })
    })

    it('validates milestone drafts before saving', () => {
      const good = { title: 'Lab 1', max_points: 10, due_week: 2, penalty_per_week: 1, max_penalty: null }
      assert.deepEqual(rules.validateMilestoneDrafts([good]), { ok: true })
      assert.equal(rules.validateMilestoneDrafts([]).ok, false)
      assert.equal(rules.validateMilestoneDrafts([{ ...good, title: '  ' }]).ok, false)
      assert.equal(rules.validateMilestoneDrafts([{ ...good, max_points: 0 }]).ok, false)
      assert.equal(rules.validateMilestoneDrafts([{ ...good, max_points: NaN }]).ok, false)
      assert.equal(rules.validateMilestoneDrafts([{ ...good, due_week: 0 }]).ok, false)
      assert.equal(rules.validateMilestoneDrafts([{ ...good, penalty_per_week: -1 }]).ok, false)
    })

    it('builds the subject and group options from the teacher classes', () => {
      const scopes = rules.matrixScopesFromClasses([
        { id: '1', class_id: '1', subject: 'Baze de date', group: '933/1', required_group: '933/1', time: '' },
        { id: '2', class_id: '2', subject: 'baze de date', group: '933/1', required_group: '933/1', time: '' },
        { id: '3', class_id: '3', subject: 'Algoritmi', group: '934', required_group: '', time: '' },
        { id: '4', class_id: '4', subject: '', group: '933', time: '' },
      ])
      assert.deepEqual(scopes, [
        { subject: 'Algoritmi', group: '934' },
        { subject: 'Baze de date', group: '933/1' },
      ])
    })
  })

  describe('service', () => {
    it('parses the matrix and tolerates unknown statuses', () => {
      const parsed = service.parseLabMatrix(MATRIX)
      assert.equal(parsed.milestones.length, 1)
      assert.equal(parsed.rows[0].grades_by_milestone['m-1'].final_score, 7)
      const grade = service.parseLabGrade({ ...GRADE_LATE, status: 'mystery', penalty_source: 'x' })
      assert.equal(grade.status, 'not_submitted')
      assert.equal(grade.penalty_source, 'auto')
      assert.equal(service.parseLabMatrix({ rows: [] }), null)
    })

    it('loads the matrix with the scope query and the bearer token', async () => {
      let url = ''
      let headers = null
      globalThis.fetch = async (input, init) => {
        url = String(input)
        headers = init.headers
        return jsonResponse(MATRIX)
      }
      const matrix = await service.getLabMatrix('Baze de date', '933/1', { token: 'tok-1' })
      assert.equal(matrix.rows.length, 2)
      assert.ok(url.endsWith('/api/teacher/lab-matrix?subject=Baze+de+date&group=933%2F1'))
      assert.equal(headers.Authorization, 'Bearer tok-1')
      globalThis.fetch = originalFetch
    })

    it('sends only the known milestone fields and omits ids for new milestones', async () => {
      let body = null
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(init.body)
        return jsonResponse({ milestones: [MILESTONE], recalculated: 2, skipped_manual: 1, skipped_waived: 0 })
      }
      const result = await service.saveLabMilestones(
        'Baze de date',
        '933/1',
        [
          { id: 'm-1', title: 'Lab 1', max_points: 10, due_week: 4, penalty_per_week: 1.5, max_penalty: null, extra: 'x' },
          { title: 'Lab 8', max_points: 12, due_week: null, penalty_per_week: 1, max_penalty: 3 },
        ],
        { token: 't' },
      )
      assert.equal(result.recalculated, 2)
      assert.equal(result.skipped_manual, 1)
      assert.equal(body.milestones[0].id, 'm-1')
      assert.equal(body.milestones[0].extra, undefined)
      assert.equal('id' in body.milestones[1], false)
      assert.equal(body.milestones[1].max_penalty, 3)
      globalThis.fetch = originalFetch
    })

    it('saves a grade with nulls intact and drops blank feedback', async () => {
      let body = null
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(init.body)
        return jsonResponse({ grade: GRADE_LATE, total_score: 7 })
      }
      const result = await service.saveLabGrade(
        {
          milestone_id: 'm-1',
          student_id: 'student-1',
          status: 'completed',
          raw_score: 10,
          submitted_week: 6,
          penalty_waived: false,
          manual_penalty: null,
          feedback: '   ',
        },
        { token: 't' },
      )
      assert.equal(result.total_score, 7)
      assert.equal(body.manual_penalty, null)
      assert.equal('feedback' in body, false)
      globalThis.fetch = originalFetch
    })

    it('surfaces a conflict from the server', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: 'Lab 1 has grades.' }, 409)
      await assert.rejects(
        service.saveLabMilestones('Baze de date', '933/1', [{ id: 'm-1', title: 'Lab 1', max_points: 10, due_week: 2, penalty_per_week: 1, max_penalty: null }], { token: 't' }),
        /Could not save the milestones \(HTTP 409\)/,
      )
      globalThis.fetch = originalFetch
    })

    it('parses student progress and drops malformed entries', async () => {
      globalThis.fetch = async () => jsonResponse([STUDENT_PROGRESS, { subject: 4 }])
      const items = await service.getStudentLabProgress({ token: 't' })
      assert.equal(items.length, 1)
      assert.equal(items[0].milestones[0].grade.feedback, 'Clean code')
      assert.equal(items[0].milestones[1].grade, null)
      globalThis.fetch = originalFetch
    })
  })

  describe('components', () => {
    it('renders the spreadsheet with cell labels, totals, and a sticky student column', async () => {
      const { LabMatrixTable } = await server.ssrLoadModule('/src/components/LabMatrixGrid.tsx')
      const html = renderToStaticMarkup(React.createElement(LabMatrixTable, { matrix: MATRIX, selected: null }))
      assert.ok(html.includes('class="lab-matrix"'))
      assert.ok(html.includes('Lab 1'))
      assert.ok(html.includes('due wk 4'))
      assert.ok(html.includes('7/10 (-3 late)'))
      assert.ok(html.includes('Not graded'))
      assert.ok(html.includes('7 / 10'))
      assert.ok(html.includes('lab-sticky'))
    })

    it('explains an empty matrix', async () => {
      const { LabMatrixTable } = await server.ssrLoadModule('/src/components/LabMatrixGrid.tsx')
      const noMilestones = renderToStaticMarkup(
        React.createElement(LabMatrixTable, { matrix: { ...MATRIX, milestones: [], rows: [] }, selected: null }),
      )
      assert.ok(noMilestones.includes('No milestones yet'))
      const noStudents = renderToStaticMarkup(
        React.createElement(LabMatrixTable, { matrix: { ...MATRIX, rows: [] }, selected: null }),
      )
      assert.ok(noStudents.includes('No students in this group yet.'))
    })

    it('shows the grade editor with the live penalty preview', async () => {
      const { default: LabGradeEditor } = await server.ssrLoadModule('/src/components/LabGradeEditor.tsx')
      const html = renderToStaticMarkup(
        React.createElement(LabGradeEditor, {
          student: MATRIX.rows[0],
          milestone: MILESTONE,
          grade: GRADE_LATE,
          currentWeek: 6,
          onCancel: () => {},
          onSaved: () => {},
        }),
      )
      assert.ok(html.includes('Save grade'))
      assert.ok(html.includes('2 weeks late -&gt; -3 pts') || html.includes('2 weeks late -> -3 pts'))
      assert.ok(html.includes('final 7'))
    })

    it('renders the milestone editor with one row per milestone', async () => {
      const { default: LabMilestoneEditor } = await server.ssrLoadModule('/src/components/LabMilestoneEditor.tsx')
      const html = renderToStaticMarkup(
        React.createElement(LabMilestoneEditor, {
          subject: 'Baze de date',
          groupScope: '933/1',
          milestones: [MILESTONE],
          onCancel: () => {},
          onSaved: () => {},
        }),
      )
      assert.ok(html.includes('aria-label="Remove Lab 1"'))
      assert.ok(html.includes('Add milestone'))
      assert.ok(html.includes('Save milestones'))
    })

    it('renders the teacher panel empty state when there are no classes', async () => {
      const { default: LabMatrixGrid } = await server.ssrLoadModule('/src/components/LabMatrixGrid.tsx')
      const html = renderToStaticMarkup(React.createElement(LabMatrixGrid, { scopes: [] }))
      assert.ok(html.includes('Lab milestones appear here once you teach a class.'))
    })

    it('renders the student lab card with progress and feedback', async () => {
      const { StudentLabSubjectCard } = await server.ssrLoadModule('/src/components/StudentLabProgress.tsx')
      const html = renderToStaticMarkup(React.createElement(StudentLabSubjectCard, { item: STUDENT_PROGRESS }))
      assert.ok(html.includes('Baze de date · Labs'))
      assert.ok(html.includes('1/7 completed'))
      assert.ok(html.includes('7/70 pts'))
      assert.ok(html.includes('7/10 (-3 late)'))
      assert.ok(html.includes('Not graded'))
      assert.ok(html.includes('Clean code'))
      assert.ok(html.includes('aria-valuenow="14"'))
    })

    it('shows the student loading state before the first fetch', async () => {
      const { default: StudentLabProgress } = await server.ssrLoadModule('/src/components/StudentLabProgress.tsx')
      const html = renderToStaticMarkup(React.createElement(StudentLabProgress, { refreshKey: 0 }))
      assert.ok(html.includes('Loading lab progress'))
    })
  })
})
