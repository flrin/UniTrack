import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let utils
let service
let tracker
let teacherManager
let originalFetch

const HOUR = 3600
const DAY = 86400
const sourceOf = (relativePath) => readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')

function studentExam(overrides = {}) {
  return {
    id: 'exam-1',
    subject: 'Baze de date',
    examType: 'Exam',
    targetScope: '933',
    startTime: '2026-12-10T07:00:00.000Z',
    endTime: '2026-12-10T09:00:00.000Z',
    primaryRoom: 'DC508',
    buildingName: 'Univ Dimitrie Cantemir',
    seatSplits: [
      { label: '931-932 (A-M)', room: 'C310' },
      { label: '933/1', room: 'DC508' },
    ],
    seatSplitNote: 'Bring your student card',
    resolvedRoomForMe: 'DC508',
    isPinnedRetake: false,
    secondsUntilStart: 4000,
    ...overrides,
  }
}

function draft(overrides = {}) {
  return {
    subject: 'Baze de date',
    examType: 'Exam',
    targetScope: '933',
    date: '2026-12-10',
    startTime: '09:00',
    endTime: '11:00',
    primaryRoom: 'DC508',
    seatSplits: [],
    seatSplitNote: '',
    ...overrides,
  }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('Exam and retake tracker', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    utils = await server.ssrLoadModule('/src/utils/exams.ts')
    service = await server.ssrLoadModule('/src/services/examService.ts')
    tracker = await server.ssrLoadModule('/src/components/StudentExamTracker.tsx')
    teacherManager = await server.ssrLoadModule('/src/components/TeacherExamManager.tsx')
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('countdown', () => {
    it('formats days, hours and minutes, and never goes negative', () => {
      assert.equal(utils.formatCountdown(3 * DAY + 4 * HOUR + 12 * 60), '3d 04h 12m')
      assert.equal(utils.formatCountdown(4 * HOUR + 12 * 60), '4h 12m')
      assert.equal(utils.formatCountdown(65), '1m 05s')
      assert.equal(utils.formatCountdown(-30), '0m 00s')
      assert.equal(utils.formatCountdown(Number.NaN), '—')
    })

    it('labels an exam as upcoming, running, or finished at the given moment', () => {
      const exam = { startTime: '2026-12-10T07:00:00.000Z', endTime: '2026-12-10T09:00:00.000Z' }
      const start = Date.parse(exam.startTime)
      const end = Date.parse(exam.endTime)
      assert.equal(utils.examTimingLabel(exam, start - HOUR * 1000), 'Starts in 1h 00m')
      assert.equal(utils.examTimingLabel(exam, start + 1000), 'In progress')
      assert.equal(utils.examTimingLabel(exam, end), 'Finished')
    })
  })

  describe('pills, filters and suggestions', () => {
    it('picks the earliest exam starting within 14 days and describes it', () => {
      const now = Date.parse('2026-12-03T08:00:00.000Z')
      const past = studentExam({ id: 'past', startTime: '2026-12-01T08:00:00.000Z', endTime: '2026-12-01T10:00:00.000Z' })
      const far = studentExam({ id: 'far', startTime: '2026-12-30T08:00:00.000Z', endTime: '2026-12-30T10:00:00.000Z' })
      const later = studentExam({ id: 'later', startTime: '2026-12-09T08:00:00.000Z', endTime: '2026-12-09T10:00:00.000Z' })
      const soon = studentExam({
        id: 'soon',
        subject: 'Arta',
        startTime: '2026-12-06T08:00:00.000Z',
        endTime: '2026-12-06T10:00:00.000Z',
      })
      assert.equal(utils.nextExamSoon([past, far, later, soon], now).id, 'soon')
      assert.equal(utils.nextExamSoon([past, far], now), null)
      assert.equal(utils.formatNextExamPill(soon, now), 'Next exam in 3 days · Arta')
    })

    it('filters by exam type and suggests only subjects that are not pinned yet', () => {
      const exams = [
        studentExam({ id: 'a', examType: 'Exam' }),
        studentExam({ id: 'b', examType: 'Colocviu' }),
        studentExam({ id: 'c', examType: 'Retake', isPinnedRetake: true }),
      ]
      assert.deepEqual(utils.filterExams(exams, 'exams').map((exam) => exam.id), ['a', 'b'])
      assert.deepEqual(utils.filterExams(exams, 'retakes').map((exam) => exam.id), ['c'])
      assert.equal(utils.filterExams(exams, 'all').length, 3)
      assert.deepEqual(
        utils.suggestSubjects(['Arta', 'Baze de date', 'Programare web'], ['programare WEB'], ''),
        ['Arta', 'Baze de date'],
      )
      assert.deepEqual(utils.suggestSubjects(['Arta', 'Baze de date'], [], 'BAZE'), ['Baze de date'])
    })
  })

  describe('parsing, validation and bodies', () => {
    it('parses the student payload into camelCase and keeps only well-formed seat splits', () => {
      const parsed = service.parseStudentExamItem({
        id: 'exam-2',
        subject: 'Programare web',
        exam_type: 'Retake',
        target_scope: 'IE2',
        start_time: '2026-12-10T07:00:00.000Z',
        end_time: '2026-12-10T09:00:00.000Z',
        primary_room: 'DC508',
        building_name: 'Univ Dimitrie Cantemir',
        seat_splits: [{ label: '933', room: 'DC508' }, { broken: true }],
        seat_split_note: null,
        resolved_room_for_me: 'DC508',
        is_pinned_retake: true,
        seconds_until_start: 90,
      })
      assert.equal(parsed.examType, 'Retake')
      assert.equal(parsed.resolvedRoomForMe, 'DC508')
      assert.equal(parsed.isPinnedRetake, true)
      assert.equal(parsed.secondsUntilStart, 90)
      assert.deepEqual(parsed.seatSplits, [{ label: '933', room: 'DC508' }])
      assert.equal(service.parseStudentExamItem({ subject: 'no id' }), null)
    })

    it('mirrors the server scope rules', () => {
      for (const scope of ['933', '933/1', '931-932', 'IE3', 'optional', 'retake_pool']) {
        assert.equal(utils.isValidScope(scope), true, scope)
      }
      for (const scope of ['', 'bad scope!', '933/3', 'DROP TABLE']) {
        assert.equal(utils.isValidScope(scope), false, scope)
      }
    })

    it('validates a draft the same way the server does', () => {
      assert.equal(utils.validateExamDraft(draft()), null)
      assert.match(utils.validateExamDraft(draft({ subject: ' ' })), /subject/)
      assert.match(utils.validateExamDraft(draft({ targetScope: 'bad scope!' })), /Target scope/)
      assert.match(utils.validateExamDraft(draft({ endTime: '08:00' })), /end after it starts/)
      assert.match(utils.validateExamDraft(draft({ primaryRoom: '' })), /primary room/)
      assert.match(utils.validateExamDraft(draft({ seatSplits: [{ label: '933', room: '' }] })), /both a label and a room/)
      assert.match(utils.validateExamDraft(draft({ seatSplitNote: 'x'.repeat(281) })), /280/)
    })

    it('builds the snake_case body in UTC, drops blank split rows and turns a blank note into null', () => {
      const body = utils.buildExamBody(
        draft({
          seatSplits: [
            { label: ' 931-932 (A-M) ', room: 'C310' },
            { label: '', room: '' },
          ],
          seatSplitNote: '   ',
        }),
      )
      assert.equal(body.subject, 'Baze de date')
      assert.equal(body.exam_type, 'Exam')
      assert.equal(body.start_time, new Date(2026, 11, 10, 9, 0).toISOString())
      assert.equal(body.end_time, new Date(2026, 11, 10, 11, 0).toISOString())
      assert.deepEqual(body.seat_splits, [{ label: '931-932 (A-M)', room: 'C310' }])
      assert.equal(body.seat_split_note, null)
      assert.throws(() => utils.buildExamBody(draft({ date: '' })), /Set the date/)
    })

    it('opens an existing exam in the form with the same window and splits', () => {
      const exam = studentExam({ seatSplitNote: null })
      const opened = utils.draftFromExam(exam)
      assert.deepEqual(opened.seatSplits, exam.seatSplits)
      assert.equal(opened.seatSplitNote, '')
      assert.equal(utils.localWindowToIso(opened.date, opened.startTime), exam.startTime)
      assert.equal(utils.localWindowToIso(opened.date, opened.endTime), exam.endTime)
    })

    it('caps the seat split builder at 20 rows', () => {
      const full = Array.from({ length: 20 }, () => ({ label: '', room: '' }))
      assert.equal(utils.addSeatSplitRow(full).length, 20)
      assert.equal(utils.addSeatSplitRow([]).length, 1)
    })
  })

  describe('heartbeat isolation', () => {
    it('keeps exam code away from check-in and geolocation', () => {
      const files = [
        'src/components/StudentExamTracker.tsx',
        'src/components/TeacherExamManager.tsx',
        'src/services/examService.ts',
        'src/utils/exams.ts',
        'src/types/exam.ts',
      ]
      for (const file of files) {
        const text = sourceOf(file)
        assert.doesNotMatch(text, /from ['"][^'"]*(checkin|geolocation|useAttendanceHeartbeat)/i, file)
        assert.doesNotMatch(text, /navigator\.geolocation|getCurrentPosition|\/api\/student\/checkin/, file)
      }
    })

    it('mounts the student tracker in the dashboard without a schedule prop', () => {
      assert.match(sourceOf('src/pages/DashboardPage.tsx'), /<StudentExamTracker \/>/)
    })
  })

  describe('service requests', () => {
    it('pins, unpins and deletes through the exam endpoints', async () => {
      const calls = []
      globalThis.fetch = async (url, init = {}) => {
        calls.push({
          url: String(url),
          method: init.method ?? 'GET',
          body: init.body ? JSON.parse(init.body) : undefined,
        })
        return jsonResponse({ pinned_retake_subjects: ['Arta'] })
      }
      try {
        assert.deepEqual(await service.pinRetake('Programare web', { token: 'token' }), ['Arta'])
        assert.deepEqual(await service.unpinRetake('Programare web', { token: 'token' }), ['Arta'])
        await service.deleteExam('exam-9', { token: 'token' })
      } finally {
        globalThis.fetch = originalFetch
      }
      assert.deepEqual(
        calls.map((call) => [call.method, call.url]),
        [
          ['POST', '/api/student/retakes/pin'],
          ['DELETE', '/api/student/retakes/pin/Programare%20web'],
          ['DELETE', '/api/teacher/exams/exam-9'],
        ],
      )
      assert.deepEqual(calls[0].body, { subject: 'Programare web' })
    })
  })

  describe('rendering', () => {
    it('shows the assigned room and the full seat split table', () => {
      const html = renderToStaticMarkup(
        React.createElement(tracker.ExamCard, {
          exam: studentExam(),
          now: Date.parse('2026-12-10T05:00:00.000Z'),
        }),
      )
      assert.match(html, /Your room: <strong>DC508<\/strong>/)
      assert.match(html, /931-932 \(A-M\)/)
      assert.match(html, /<td>C310<\/td>/)
      assert.match(html, /Starts in 2h 00m/)
    })

    it('tells the student to check the table when no split names them', () => {
      const html = renderToStaticMarkup(
        React.createElement(tracker.ExamCard, {
          exam: studentExam({ resolvedRoomForMe: null }),
          now: Date.parse('2026-12-10T05:00:00.000Z'),
        }),
      )
      assert.match(html, /Check the table for your room\./)
      assert.doesNotMatch(html, /Your room:/)
    })

    it('lists pinned retakes with Unpin and offers the other subjects to pin', () => {
      const html = renderToStaticMarkup(
        React.createElement(tracker.PinnedRetakesDrawer, {
          pinned: ['Programare web'],
          subjects: ['Arta', 'Baze de date', 'Programare web'],
          query: '',
          busySubject: null,
          error: null,
          onQueryChange() {},
          onPin() {},
          onUnpin() {},
        }),
      )
      assert.match(html, /<span>Programare web<\/span><button[^>]*>Unpin<\/button>/)
      assert.match(html, /<span>Arta<\/span><button[^>]*>Pin<\/button>/)
      assert.match(html, /<span>Baze de date<\/span><button[^>]*>Pin<\/button>/)
      assert.doesNotMatch(html, /<span>Programare web<\/span><button[^>]*>Pin<\/button>/)
    })

    it('renders the student tracker before its exams load', () => {
      const html = renderToStaticMarkup(React.createElement(tracker.default))
      assert.match(html, /Manage pinned retakes/)
      assert.match(html, /Loading exams/)
    })

    it('renders the teacher manager with only the subjects the teacher teaches', () => {
      const html = renderToStaticMarkup(
        React.createElement(teacherManager.default, { subjects: ['Baze de date', 'Programare web'] }),
      )
      assert.match(html, /Publish an exam/)
      assert.match(html, /<option value="Baze de date">Baze de date<\/option>/)
      assert.match(html, /\+ Add split row/)
      assert.doesNotMatch(html, /<option value="Arta">/)
    })
  })
})
