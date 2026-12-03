import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let rules
let service
let booking
let bookingPanel
let teacherPanel
let originalFetch

const sourceOf = (relativePath) => readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const RULE_RAW = {
  id: 'rule-1',
  teacher_id: 'teacher-1',
  day_of_week: 3,
  start_time_local: '14:00',
  end_time_local: '15:00',
  location_type: 'in_person',
  room: 'DC508',
  building_name: 'Univ Dimitrie Cantemir',
  meeting_url: null,
  notes: 'Thesis advising',
  is_active: true,
}

const SLOT_RAW = {
  rule_id: 'rule-1',
  slot_start: '2030-01-03T12:00:00Z',
  slot_end: '2030-01-03T12:15:00Z',
  location_type: 'in_person',
  location_detail: 'DC508 (Univ Dimitrie Cantemir)',
  is_booked: false,
  booked_by_me: false,
}

const BOOKING_RAW = {
  id: 'b-1',
  rule_id: 'rule-1',
  teacher_id: 'teacher-1',
  teacher_name: 'Grigoreta Cojocar',
  student_id: 'student-1',
  student_name: 'Alice Doe',
  slot_start: '2030-01-03T12:00:00Z',
  slot_end: '2030-01-03T12:15:00Z',
  location_type: 'in_person',
  location_detail: 'DC508 (Univ Dimitrie Cantemir)',
  agenda_note: 'Thesis chapter 2 feedback',
  status: 'cancelled',
  cancelled_by: 'teacher',
  cancellation_reason: 'Moved to Monday',
  created_at: '2030-01-01T09:00:00Z',
}

function draft(overrides = {}) {
  return {
    dayOfWeek: 3,
    startTimeLocal: '14:00',
    endTimeLocal: '15:00',
    locationType: 'in_person',
    room: 'DC508',
    meetingUrl: '',
    notes: '',
    ...overrides,
  }
}

function slot(overrides = {}) {
  return {
    ruleId: 'rule-1',
    slotStart: '2030-01-03T12:00:00.000Z',
    slotEnd: '2030-01-03T12:15:00.000Z',
    locationType: 'in_person',
    locationDetail: 'DC508 (Univ Dimitrie Cantemir)',
    isBooked: false,
    bookedByMe: false,
    ...overrides,
  }
}

describe('Office hours booking', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/officeHours.ts')
    service = await server.ssrLoadModule('/src/services/officeHoursService.ts')
    bookingPanel = await server.ssrLoadModule('/src/components/OfficeHoursBookingPanel.tsx')
    teacherPanel = await server.ssrLoadModule('/src/components/TeacherOfficeHoursPanel.tsx')
    booking = service
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('rules and agendas', () => {
    it('validates a block the same way the server does', () => {
      assert.equal(rules.validateRuleDraft(draft()), null)
      assert.match(rules.validateRuleDraft(draft({ room: '' })), /Choose a room/)
      assert.match(rules.validateRuleDraft(draft({ endTimeLocal: '14:10' })), /at least 15 minutes/)
      assert.match(rules.validateRuleDraft(draft({ startTimeLocal: '9:00' })), /HH:MM/)
      assert.match(rules.validateRuleDraft(draft({ dayOfWeek: 7 })), /day of the week/)
      assert.match(
        rules.validateRuleDraft(draft({ locationType: 'online', room: '', meetingUrl: 'teams.example' })),
        /meeting link/,
      )
      assert.equal(
        rules.validateRuleDraft(draft({ locationType: 'online', room: '', meetingUrl: 'https://teams.microsoft.com/x' })),
        null,
      )
    })

    it('builds the snake_case body and drops the field that does not apply', () => {
      assert.deepEqual(rules.buildRuleBody(draft({ notes: '  Thesis advising  ' })), {
        day_of_week: 3,
        start_time_local: '14:00',
        end_time_local: '15:00',
        location_type: 'in_person',
        room: 'DC508',
        meeting_url: null,
        notes: 'Thesis advising',
      })
      const online = rules.buildRuleBody(
        draft({ locationType: 'online', room: 'DC508', meetingUrl: ' https://teams.microsoft.com/x ' }),
      )
      assert.equal(online.room, null)
      assert.equal(online.meeting_url, 'https://teams.microsoft.com/x')
      assert.equal(online.notes, null)
    })

    it('checks the agenda length the same way the server does', () => {
      assert.match(rules.validateAgenda('  ok  '), /at least 5/)
      assert.equal(rules.validateAgenda('Thesis chapter 2 feedback'), null)
      assert.match(rules.validateAgenda('x'.repeat(401)), /at most 400/)
    })
  })

  describe('slots and labels', () => {
    it('groups slots by local day in time order', () => {
      const first = new Date(2030, 0, 3, 14, 0).toISOString()
      const second = new Date(2030, 0, 3, 14, 15).toISOString()
      const nextDay = new Date(2030, 0, 4, 9, 0).toISOString()
      const groups = rules.groupSlotsByDay([
        slot({ slotStart: nextDay, slotEnd: nextDay }),
        slot({ slotStart: second, slotEnd: second }),
        slot({ slotStart: first, slotEnd: first }),
      ])
      assert.equal(groups.length, 2)
      assert.deepEqual(
        groups[0].slots.map((item) => item.slotStart),
        [first, second],
      )
      assert.equal(groups[1].slots.length, 1)
    })

    it('labels the place and says when a cancel is still allowed', () => {
      assert.equal(rules.locationBadge('in_person', 'DC508 (Univ Dimitrie Cantemir)'), 'In person · DC508 (Univ Dimitrie Cantemir)')
      assert.equal(rules.locationBadge('online', 'https://teams.microsoft.com/l/x'), 'Online · MS Teams')
      const future = Date.parse('2030-01-03T12:00:00Z') - 60_000
      assert.equal(rules.canCancel({ status: 'confirmed', slotStart: '2030-01-03T12:00:00Z' }, future), true)
      assert.equal(rules.canCancel({ status: 'cancelled', slotStart: '2030-01-03T12:00:00Z' }, future), false)
      assert.equal(rules.canCancel({ status: 'confirmed', slotStart: '2030-01-03T12:00:00Z' }, Date.parse('2030-01-04T00:00:00Z')), false)
    })

    it('tells the other party who cancelled', () => {
      const notice = rules.cancellationNotice(
        { slotStart: '2030-01-03T12:00:00Z', teacherName: 'Grigoreta Cojocar', studentName: 'Alice Doe' },
        'teacher',
      )
      assert.equal(notice.title, 'Consultation cancelled')
      assert.match(notice.body, /Grigoreta Cojocar cancelled/)
    })
  })

  describe('parsing', () => {
    it('parses a consultation and a realtime event from snake_case', () => {
      const parsed = booking.parseOfficeHourBooking(BOOKING_RAW)
      assert.equal(parsed.status, 'cancelled')
      assert.equal(parsed.cancelledBy, 'teacher')
      assert.equal(parsed.agendaNote, 'Thesis chapter 2 feedback')
      assert.equal(parsed.cancellationReason, 'Moved to Monday')
      assert.equal(booking.parseOfficeHourBooking({ id: 3 }), null)

      const event = booking.parseOfficeHourEvent({
        booking_id: 'b-1',
        status: 'cancelled',
        cancelled_by: 'student',
        slot_start: '2030-01-03T12:00:00Z',
      })
      assert.equal(event.cancelledBy, 'student')
      assert.equal(booking.parseOfficeHourEvent({}), null)
    })

    it('parses a slot and a block', () => {
      const parsedSlot = booking.parseOfficeHourSlot(SLOT_RAW)
      assert.equal(parsedSlot.isBooked, false)
      assert.equal(parsedSlot.locationDetail, 'DC508 (Univ Dimitrie Cantemir)')
      const parsedRule = booking.parseOfficeHourRule(RULE_RAW)
      assert.equal(parsedRule.dayOfWeek, 3)
      assert.equal(parsedRule.room, 'DC508')
      assert.equal(parsedRule.isActive, true)
    })
  })

  describe('service requests', () => {
    it('books, cancels, prepares an invite, and pauses through the expected endpoints', async () => {
      const calls = []
      globalThis.fetch = async (url, init = {}) => {
        const body = init.body ? JSON.parse(init.body) : undefined
        calls.push({ url: String(url), method: init.method ?? 'GET', body })
        if (String(url).endsWith('/invite-token')) return jsonResponse({ url: '/api/office-hours/bookings/b-1/invite.ics?dl=t' })
        if (init.method === 'DELETE') return jsonResponse({ message: 'Office-hours block paused' })
        if (String(url).endsWith('/slots?days=14')) return jsonResponse([SLOT_RAW])
        return jsonResponse(BOOKING_RAW, 201)
      }
      try {
        const created = await service.createOfficeHourBooking(booking.parseOfficeHourSlot(SLOT_RAW), '  Thesis chapter 2 feedback  ', {
          token: 'token',
        })
        assert.equal(created.id, 'b-1')
        await service.cancelOfficeHourBooking('b-1', '   ', { token: 'token' })
        await service.cancelOfficeHourBooking('b-1', 'Moved to Monday', { token: 'token' })
        assert.equal(await service.requestInviteLink('b-1', { token: 'token' }), '/api/office-hours/bookings/b-1/invite.ics?dl=t')
        await service.pauseOfficeHourRule('rule-1', { token: 'token' })
        const open = await service.listTeacherSlots('teacher-1', 14, { token: 'token' })
        assert.equal(open.length, 1)
      } finally {
        globalThis.fetch = originalFetch
      }

      assert.deepEqual(calls[0], {
        url: '/api/office-hours/bookings',
        method: 'POST',
        body: { rule_id: 'rule-1', slot_start: '2030-01-03T12:00:00Z', agenda_note: 'Thesis chapter 2 feedback' },
      })
      assert.deepEqual(calls[1].body, { reason: null })
      assert.deepEqual(calls[2].body, { reason: 'Moved to Monday' })
      assert.equal(calls[3].url, '/api/office-hours/bookings/b-1/invite-token')
      assert.equal(calls[4].url, '/api/teacher/office-hours/rules/rule-1')
      assert.equal(calls[4].method, 'DELETE')
      assert.equal(calls[5].url, '/api/office-hours/teachers/teacher-1/slots?days=14')
    })
  })

  describe('isolation', () => {
    it('keeps office hours away from check-in and geolocation', () => {
      for (const file of [
        'src/components/OfficeHoursBookingPanel.tsx',
        'src/components/TeacherOfficeHoursPanel.tsx',
        'src/services/officeHoursService.ts',
        'src/utils/officeHours.ts',
        'src/types/officeHours.ts',
      ]) {
        const text = sourceOf(file)
        assert.doesNotMatch(text, /from ['"][^'"]*(checkin|geolocation|useAttendanceHeartbeat)/i, file)
        assert.doesNotMatch(text, /navigator\.geolocation|getCurrentPosition|\/api\/student\/checkin/, file)
      }
    })
  })

  describe('rendering', () => {
    it('shows the teacher directory and the empty state before data loads', () => {
      const html = renderToStaticMarkup(React.createElement(bookingPanel.default))
      assert.match(html, /Search teachers/)
      assert.match(html, /No teacher has published office hours yet/)
      assert.match(html, /Choose a teacher/)
      assert.match(html, /My upcoming consultations/)
    })

    it('shows the publishing form and the empty lists for a teacher', () => {
      const html = renderToStaticMarkup(React.createElement(teacherPanel.default))
      assert.match(html, /Publish office hours/)
      assert.match(html, /No active blocks\./)
      assert.match(html, /No consultations booked yet\./)
    })
  })
})
