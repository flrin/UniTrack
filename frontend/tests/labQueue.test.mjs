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

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const TICKET_MINE = {
  id: 'tk-1',
  class_session_id: 's-lab',
  status: 'waiting',
  is_mine: true,
  is_makeup_visit: false,
  student_id: 'student-1',
  student_name: 'Alice Doe',
  student_group: '933/1',
  note: 'Lab 2 demo',
  milestone_id: 'm-1',
  milestone_title: 'Lab 1',
  attachment_file_id: null,
  attachment_download_url: null,
  queue_position: 2,
  estimated_wait_minutes: 10,
  deferred_count: 0,
  joined_at: '2026-11-02T09:00:00',
  called_at: null,
  completed_at: null,
}

const TICKET_OTHER = {
  ...TICKET_MINE,
  id: 'tk-2',
  is_mine: false,
  is_makeup_visit: true,
  student_id: null,
  student_name: null,
  student_group: null,
  note: null,
  milestone_id: null,
  milestone_title: null,
  queue_position: 1,
  estimated_wait_minutes: 0,
  status: 'grading',
  called_at: '2026-11-02T09:05:00',
}

const SNAPSHOT = {
  class_id: 's-lab',
  current_grading: TICKET_OTHER,
  waiting: [TICKET_MINE],
  recent_done: [],
  avg_minutes_per_student: 6.5,
  my_ticket: TICKET_MINE,
}

const VISIT_LAB = {
  class_id: 's-lab',
  subject: 'Baze de date',
  group: '933/1',
  time: '08:00 - 10:00',
  room: 'DC508',
  building_name: 'Univ Dimitrie Cantemir',
  target_lat: 46.7729,
  target_lng: 23.6213,
  already_checked_in: false,
}

describe('Lab demo queue: rules, services and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/labQueue.ts')
    service = await server.ssrLoadModule('/src/services/labQueueService.ts')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('rules', () => {
    it('recognizes lab class types and rejects an empty note', () => {
      assert.equal(rules.isLabClassType('Laborator'), true)
      assert.equal(rules.isLabClassType(' lab '), true)
      assert.equal(rules.isLabClassType('Curs'), false)
      assert.equal(rules.isLabClassType(null), false)
      assert.match(rules.validateJoinDraft({ note: '   ', milestoneId: null, attachmentFileId: null }), /note/i)
      assert.equal(rules.validateJoinDraft({ note: 'Lab 2', milestoneId: null, attachmentFileId: null }), null)
      assert.match(
        rules.validateJoinDraft({ note: 'x'.repeat(501), milestoneId: null, attachmentFileId: null }),
        /500/,
      )
    })

    it('builds the join body with snake_case keys and drops empty optionals', () => {
      assert.deepEqual(rules.buildJoinBody({ note: ' Lab 2 ', milestoneId: null, attachmentFileId: null }), {
        note: 'Lab 2',
      })
      assert.deepEqual(
        rules.buildJoinBody({ note: 'Lab 2', milestoneId: 'm-1', attachmentFileId: 'f-1' }),
        { note: 'Lab 2', milestone_id: 'm-1', attachment_file_id: 'f-1' },
      )
    })

    it('sends a grade only with a milestone and either a score or a waiver', () => {
      const base = {
        milestoneId: 'm-1',
        status: 'completed',
        rawScore: null,
        penaltyWaived: false,
        manualPenalty: null,
        feedback: '',
      }
      assert.equal(rules.gradeFromDraft({ ...base, milestoneId: null, rawScore: 8 }), null)
      assert.equal(rules.gradeFromDraft(base), null)
      assert.notEqual(rules.gradeFromDraft({ ...base, rawScore: 8 }), null)
      assert.notEqual(rules.gradeFromDraft({ ...base, penaltyWaived: true }), null)
    })

    it('validates the raw score against the milestone maximum', () => {
      const draft = {
        milestoneId: 'm-1',
        status: 'completed',
        rawScore: 11,
        penaltyWaived: false,
        manualPenalty: null,
        feedback: '',
      }
      assert.match(rules.validateQueueGradeDraft(draft, 10), /10/)
      assert.equal(rules.validateQueueGradeDraft({ ...draft, rawScore: 9 }, 10), null)
      assert.match(rules.validateQueueGradeDraft({ ...draft, rawScore: -1 }, 10), /negative/)
    })

    it('builds the grade body with waived penalties clearing the manual value', () => {
      const body = rules.buildGradeBody({
        milestoneId: 'm-1',
        status: 'completed',
        rawScore: 7,
        penaltyWaived: true,
        manualPenalty: 2,
        feedback: '  Good  ',
      })
      assert.deepEqual(body, {
        milestone_id: 'm-1',
        status: 'completed',
        raw_score: 7,
        penalty_waived: true,
        manual_penalty: null,
        feedback: 'Good',
      })
    })

    it('labels positions, waits and visiting checks for the student', () => {
      assert.equal(rules.formatWaitMinutes(0), 'Next up')
      assert.equal(rules.formatWaitMinutes(10), 'about 10 min')
      assert.equal(rules.formatWaitMinutes(null), '')
      const mine = service.parseQueueTicket(TICKET_MINE)
      const other = service.parseQueueTicket(TICKET_OTHER)
      assert.equal(rules.ticketPositionLabel(other), 'Being graded now')
      assert.equal(rules.ticketPositionLabel(mine), '#2 in queue')
      assert.equal(rules.ticketDisplayName({ ...mine, isMakeupVisit: true }), 'Alice Doe (visitor)')
      assert.equal(rules.canLeaveQueue(mine), true)
      assert.equal(rules.canLeaveQueue(other), false)
      assert.match(rules.visitingCheckinMessage(340.4, 100), /340 m.*100 m/)
      assert.equal(rules.truncateNote('a'.repeat(120)).length, 90)
    })
  })

  describe('services', () => {
    it('masks other students and keeps the snapshot shape', () => {
      const snapshot = service.parseLabQueueSnapshot(SNAPSHOT)
      assert.equal(snapshot.currentGrading.isMakeupVisit, true)
      assert.equal(snapshot.currentGrading.studentName, null)
      assert.equal(snapshot.waiting[0].note, 'Lab 2 demo')
      assert.equal(snapshot.myTicket.queuePosition, 2)
      assert.equal(snapshot.avgMinutesPerStudent, 6.5)
      assert.equal(service.parseLabQueueSnapshot({ waiting: [] }), null)
    })

    it('parses the realtime payloads', () => {
      assert.deepEqual(
        service.parseQueueCalledEvent({ ticket_id: 'tk-1', class_session_id: 's-lab', subject: 'Baze de date' }),
        { ticketId: 'tk-1', classSessionId: 's-lab', subject: 'Baze de date' },
      )
      assert.equal(service.parseQueueCalledEvent({}), null)
      assert.equal(service.parseDeferredTicketId({ deferred_ticket_id: 'tk-1' }), 'tk-1')
      assert.equal(service.parseDeferredTicketId({ grading_ticket_id: null }), null)
    })

    it('lists visiting labs with the bearer token', async () => {
      let headers = null
      globalThis.fetch = async (_url, init) => {
        headers = init.headers
        return jsonResponse([VISIT_LAB])
      }
      const labs = await service.getVisitingLabs({ token: 'tok-9' })
      globalThis.fetch = originalFetch
      assert.equal(labs[0].classId, 's-lab')
      assert.equal(labs[0].alreadyCheckedIn, false)
      assert.equal(headers.Authorization, 'Bearer tok-9')
    })

    it('reports a refused check-in with the distance and radius', async () => {
      globalThis.fetch = async () =>
        jsonResponse(
          {
            detail: 'You must be inside the visiting lab room to check in',
            distance_meters: 3120,
            radius_meters: 100,
          },
          403,
        )
      try {
        await service.visitingCheckin('s-lab', { lat: 1, lng: 2 }, { token: 'tok' })
        assert.fail('expected a refusal')
      } catch (err) {
        assert.ok(err instanceof service.VisitingCheckinRejected)
        assert.equal(err.distanceMeters, 3120)
        assert.equal(err.radiusMeters, 100)
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('joins the queue with the snake_case body', async () => {
      let body = null
      globalThis.fetch = async (_url, init) => {
        body = JSON.parse(init.body)
        return jsonResponse({ ...SNAPSHOT, my_ticket: TICKET_MINE }, 201)
      }
      const snapshot = await service.joinLabQueue(
        's-lab',
        { note: 'Lab 2 demo', milestoneId: 'm-1', attachmentFileId: null },
        { token: 'tok' },
      )
      globalThis.fetch = originalFetch
      assert.deepEqual(body, { note: 'Lab 2 demo', milestone_id: 'm-1' })
      assert.equal(snapshot.myTicket.id, 'tk-1')
    })

    it('calls the next student without a body when there is no grade', async () => {
      let init = null
      globalThis.fetch = async (_url, requestInit) => {
        init = requestInit
        return jsonResponse(SNAPSHOT)
      }
      await service.callNextStudent('s-lab', null, { token: 'tok' })
      globalThis.fetch = originalFetch
      assert.equal(init.body, undefined)
      assert.equal(init.method, 'POST')
    })
  })

  describe('UI', () => {
    it('renders the empty state of the student panel when no lab is running', async () => {
      const { default: StudentLabQueuePanel } = await server.ssrLoadModule('/src/components/StudentLabQueuePanel.tsx')
      const html = renderToStaticMarkup(React.createElement(StudentLabQueuePanel, { homeLabs: [] }))
      assert.match(html, /No lab is running for your subjects right now/)
    })

    it('renders the teacher panel with an empty current slot', async () => {
      const { default: TeacherLabQueuePanel } = await server.ssrLoadModule('/src/components/TeacherLabQueuePanel.tsx')
      const html = renderToStaticMarkup(
        React.createElement(TeacherLabQueuePanel, { classId: 's-lab', subject: 'Baze de date', group: '933/1' }),
      )
      assert.match(html, /No one is being graded right now/)
      assert.match(html, /Call next student/)
    })
  })
})
