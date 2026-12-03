import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let rules
let service
let teacherService
let rosterModule
let popoverModule
let activityModule
let summaryModule
let originalFetch
let storage

const ENTRY = {
  id: 'e1',
  student_id: 'student-1',
  student_name: 'Alice Doe',
  teacher_id: 'teacher-1',
  teacher_name: 'Grigoreta Cojocar',
  class_session_id: 's-lab',
  session_date: '2026-11-02T08:00:00Z',
  subject: 'Baze de date',
  class_type: 'Laborator',
  points: 0.5,
  reason: 'Solved exercise 3 on board',
  is_voided: false,
  created_at: '2026-11-02T09:00:00Z',
}

const ENTRY_DEDUCTION = {
  ...ENTRY,
  id: 'e2',
  class_type: 'Curs',
  points: -0.25,
  reason: 'Left early',
}

const ACTIVITY = {
  subject: 'Baze de date',
  bonus_total: 1.25,
  breakdown_by_type: { Curs: 0.5, Seminar: 1, Laborator: 0.25 },
  quiz_total: 0,
  lab_total: 0,
  continuous_total: 1.25,
  entries: [ENTRY, ENTRY_DEDUCTION],
}

const RESULT = {
  entry: ENTRY,
  session_bonus_points: 0.5,
  subject_activity_total: 1.25,
}

const ROSTER_STUDENT = {
  id: 'student-1',
  name: 'Alice Doe',
  group: '933/1',
  status: 'Present',
  override: false,
  student_id: 'student-1',
  user_id: 'student-1',
  last_seen_seconds_ago: 10,
  session_bonus_points: 0.25,
  subject_activity_total: 1.25,
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Bonus points: rules, services and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/bonusPoints.ts')
    service = await server.ssrLoadModule('/src/services/bonusPointService.ts')
    teacherService = await server.ssrLoadModule('/src/services/teacherService.ts')
    rosterModule = await server.ssrLoadModule('/src/components/StudentRoster.tsx')
    popoverModule = await server.ssrLoadModule('/src/components/BonusPointPopover.tsx')
    activityModule = await server.ssrLoadModule('/src/components/StudentActivityScores.tsx')
    summaryModule = await server.ssrLoadModule('/src/components/TeacherActivitySummary.tsx')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('award validation', () => {
    it('rejects blank, zero, non-numeric and out-of-range points', () => {
      assert.equal(rules.validateAwardDraft('').ok, false)
      assert.equal(rules.validateAwardDraft('0').ok, false)
      assert.equal(rules.validateAwardDraft('abc').ok, false)
      assert.equal(rules.validateAwardDraft('100.5').ok, false)
      assert.equal(rules.validateAwardDraft('-100.5', 'x').ok, false)
    })

    it('requires a note when points are removed', () => {
      const result = rules.validateAwardDraft('-0.25', '   ')
      assert.deepEqual(result, { ok: false, error: 'A note is required when removing points.' })
    })

    it('accepts a comma decimal and trims the note', () => {
      assert.deepEqual(rules.validateAwardDraft('0,25', '  Solved it  '), {
        ok: true,
        points: 0.25,
        reason: 'Solved it',
      })
      assert.deepEqual(rules.validateAwardDraft('1'), { ok: true, points: 1, reason: null })
    })

    it('limits the note length', () => {
      const result = rules.validateAwardDraft('0.25', 'x'.repeat(241))
      assert.equal(result.ok, false)
    })
  })

  describe('labels and formatting', () => {
    it('formats signed points and the roster activity label', () => {
      assert.equal(rules.formatSignedPoints(0.25), '+0.25')
      assert.equal(rules.formatSignedPoints(-0.5), '-0.5')
      assert.equal(rules.formatPoints(1.25), '1.25 pts')
      assert.equal(rules.rosterActivityLabel(1.25, 0.25), '1.25 pts (+0.25 today)')
      assert.equal(rules.rosterActivityLabel(0, 0), '0 pts')
    })

    it('lists only non-zero breakdown pills in lecture, seminar, lab, other order', () => {
      const pills = rules.breakdownPills({ Laborator: 0.25, Curs: 0.5, Seminar: 0 })
      assert.deepEqual(
        pills.map((pill) => [pill.label, pill.value]),
        [
          ['Lecture', 0.5],
          ['Lab', 0.25],
        ],
      )
    })

    it('builds the toast text for a bonus event', () => {
      assert.equal(
        rules.bonusToastMessage({ subject: 'Baze de date', points: 0.25 }),
        '+0.25 pts in Baze de date!',
      )
    })

    it('exports subject totals as CSV with quoted cells', () => {
      const csv = rules.buildActivityCsv([
        {
          student_id: 's1',
          student_name: 'Doe, Alice "A"',
          group: '933/1',
          subject: 'Baze de date',
          total_points: 1.25,
          breakdown_by_type: { Curs: 0.5, Laborator: 0.75 },
        },
      ])
      const [header, row] = csv.split('\r\n')
      assert.equal(header, 'Student,Group,Subject,Total,Lecture,Seminar,Lab,Other')
      assert.equal(row, '"Doe, Alice ""A""",933/1,Baze de date,1.25,0.5,0,0.75,0')
    })
  })

  describe('service parsing', () => {
    it('drops entries without an id and keeps subject activity', () => {
      assert.equal(service.parseBonusEntry({ student_id: 'x', subject: 'a', points: 1 }), null)
      const parsed = service.parseSubjectActivity({
        ...ACTIVITY,
        entries: [ENTRY, { id: 'broken' }],
      })
      assert.equal(parsed.subject, 'Baze de date')
      assert.equal(parsed.entries.length, 1)
      assert.equal(parsed.continuous_total, 1.25)
    })

    it('reads the bonus.awarded payload', () => {
      assert.deepEqual(service.parseBonusAwardedEvent({ subject: 'Baze de date', points: 0.5 }), {
        subject: 'Baze de date',
        points: 0.5,
      })
      assert.equal(service.parseBonusAwardedEvent({ points: 0.5 }), null)
    })
  })

  describe('service calls', () => {
    it('posts an award with the bearer token and omits an empty note', async () => {
      let sent = null
      globalThis.fetch = async (url, init) => {
        sent = { url: String(url), method: init.method, headers: init.headers, body: JSON.parse(init.body) }
        return jsonResponse(RESULT, 201)
      }
      const result = await service.awardBonusPoints(
        { class_id: 's-lab', student_id: 'student-1', points: 0.5 },
        { token: 'tok-1' },
      )
      assert.equal(result.entry.id, 'e1')
      assert.equal(sent.method, 'POST')
      assert.ok(sent.url.endsWith('/api/teacher/bonus-points'))
      assert.equal(sent.headers.Authorization, 'Bearer tok-1')
      assert.deepEqual(sent.body, { class_id: 's-lab', student_id: 'student-1', points: 0.5 })
      globalThis.fetch = originalFetch
    })

    it('sends the note when one is given', async () => {
      let body = null
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(init.body)
        return jsonResponse(RESULT, 201)
      }
      await service.awardBonusPoints(
        { class_id: 's-lab', student_id: 'student-1', points: -0.25, reason: 'Left early' },
        { token: 't' },
      )
      assert.equal(body.reason, 'Left early')
      globalThis.fetch = originalFetch
    })

    it('surfaces the HTTP status when the server rejects an award', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: [{ msg: 'bad' }] }, 422)
      await assert.rejects(
        service.awardBonusPoints({ class_id: 's-lab', student_id: 'student-1', points: 1 }, { token: 't' }),
        /Could not save the points \(HTTP 422\)/,
      )
      globalThis.fetch = originalFetch
    })

    it('voids an entry by id', async () => {
      let url = ''
      globalThis.fetch = async (input) => {
        url = String(input)
        return jsonResponse({ ...RESULT, entry: { ...ENTRY, is_voided: true } })
      }
      const result = await service.voidBonusPoint('e1', { token: 't' })
      assert.equal(result.entry.is_voided, true)
      assert.ok(url.endsWith('/api/teacher/bonus-points/e1/void'))
      globalThis.fetch = originalFetch
    })

    it('builds the ledger query and skips blank filters', async () => {
      let url = ''
      globalThis.fetch = async (input) => {
        url = String(input)
        return jsonResponse([ENTRY, { bad: true }])
      }
      const items = await service.getBonusPointLog(
        { class_id: 's-lab', student_id: 'student-1', subject: ' ', class_type: '' },
        { token: 't' },
      )
      assert.equal(items.length, 1)
      assert.ok(url.endsWith('/api/teacher/bonus-points?class_id=s-lab&student_id=student-1'))
      globalThis.fetch = originalFetch
    })

    it('builds the summary query', async () => {
      let url = ''
      globalThis.fetch = async (input) => {
        url = String(input)
        return jsonResponse([])
      }
      await service.getBonusPointSummary({ subject: 'Baze de date', class_type: 'Laborator' }, { token: 't' })
      assert.ok(url.endsWith('/api/teacher/bonus-points/summary?subject=Baze+de+date&class_type=Laborator'))
      globalThis.fetch = originalFetch
    })

    it('loads the student activity scores', async () => {
      globalThis.fetch = async () => jsonResponse([ACTIVITY, { subject: 7 }])
      const items = await service.getStudentActivityScores({ token: 't' })
      assert.equal(items.length, 1)
      assert.equal(items[0].breakdown_by_type.Seminar, 1)
      globalThis.fetch = originalFetch
    })

    it('maps the roster activity fields and defaults them to zero', async () => {
      globalThis.fetch = async () =>
        jsonResponse([
          { ...ROSTER_STUDENT, session_bonus_points: 0.5, subject_activity_total: 2 },
          { id: 'student-2', name: 'Bob', group: '933/2', status: 'Pending', override: false },
        ])
      const roster = await teacherService.getRoster('s-lab', 't')
      assert.equal(roster[0].session_bonus_points, 0.5)
      assert.equal(roster[0].subject_activity_total, 2)
      assert.equal(roster[1].session_bonus_points, 0)
      assert.equal(roster[1].subject_activity_total, 0)
      globalThis.fetch = originalFetch
    })
  })

  describe('components', () => {
    it('renders the roster Activity column with quick-award pills and the custom button', () => {
      const html = renderToStaticMarkup(
        React.createElement(rosterModule.default, {
          students: [ROSTER_STUDENT],
          classId: 's-lab',
        }),
      )
      assert.ok(html.includes('<th>Activity</th>'))
      assert.ok(html.includes('1.25 pts (+0.25 today)'))
      assert.ok(html.includes('aria-label="Award +0.25 points to Alice Doe"'))
      assert.ok(html.includes('aria-label="Award +0.5 points to Alice Doe"'))
      assert.ok(html.includes('aria-label="Award +1.0 points to Alice Doe"'))
      assert.ok(html.includes('aria-label="Custom points for Alice Doe"'))
      assert.ok(html.includes('Manual Override'))
    })

    it('renders the custom award popover with its form and loading state', () => {
      const html = renderToStaticMarkup(
        React.createElement(popoverModule.default, {
          classId: 's-lab',
          student: ROSTER_STUDENT,
          onClose: () => {},
          onChanged: () => {},
        }),
      )
      assert.ok(html.includes('role="dialog"'))
      assert.ok(html.includes('aria-label="Activity points for Alice Doe"'))
      assert.ok(html.includes('Note (optional)'))
      assert.ok(html.includes('Save points'))
      assert.ok(html.includes('Loading entries'))
    })

    it('renders a subject card with total, breakdown pills and the activity log', () => {
      const html = renderToStaticMarkup(React.createElement(activityModule.ActivityCard, { item: ACTIVITY }))
      assert.ok(html.includes('Baze de date'))
      assert.ok(html.includes('1.25 pts'))
      assert.ok(html.includes('Lecture: +0.5'))
      assert.ok(html.includes('Seminar: +1'))
      assert.ok(html.includes('Lab: +0.25'))
      assert.ok(html.includes('Activity log (2)'))
      assert.ok(html.includes('Solved exercise 3 on board'))
      assert.ok(html.includes('-0.25'))
    })

    it('shows a card without points as zero with an empty state', () => {
      const html = renderToStaticMarkup(
        React.createElement(activityModule.ActivityCard, {
          item: { ...ACTIVITY, bonus_total: 0, breakdown_by_type: {}, continuous_total: 0, entries: [] },
        }),
      )
      assert.ok(html.includes('0 pts'))
      assert.ok(html.includes('No points yet this semester.'))
      assert.ok(!html.includes('Activity log'))
    })

    it('shows the student scores loading state before the first fetch', () => {
      const html = renderToStaticMarkup(React.createElement(activityModule.default, { refreshKey: 0 }))
      assert.ok(html.includes('Loading activity scores'))
    })

    it('renders the teacher totals panel with its controls', () => {
      const html = renderToStaticMarkup(
        React.createElement(summaryModule.default, { subjects: ['Baze de date'] }),
      )
      assert.ok(html.includes('Subject activity totals'))
      assert.ok(html.includes('Export CSV'))
      assert.ok(html.includes('Lecture'))
      assert.ok(html.includes('Lab'))
    })

    it('explains the empty teacher panel when there are no subjects', () => {
      const html = renderToStaticMarkup(React.createElement(summaryModule.default, { subjects: [] }))
      assert.ok(html.includes('No subjects to show yet.'))
    })
  })
})
