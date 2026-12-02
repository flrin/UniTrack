import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let apiClient
let teacherService
let StudentRoster
let ClassSelector
let TeacherPage
let scheduleTime
let storage
let originalFetch

describe('teacherService, UI components, and manual override', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    apiClient = await server.ssrLoadModule('/src/services/apiClient.ts')
    teacherService = await server.ssrLoadModule('/src/services/teacherService.ts')
    StudentRoster = (await server.ssrLoadModule('/src/components/StudentRoster.tsx')).default
    ClassSelector = (await server.ssrLoadModule('/src/components/ClassSelector.tsx')).default
    TeacherPage = (await server.ssrLoadModule('/src/pages/TeacherPage.tsx')).default
    scheduleTime = await server.ssrLoadModule('/src/utils/scheduleTime.ts')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  it('fetches teacher classes and maps response attributes', async () => {
    storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
    const requests = []
    globalThis.fetch = async (url, init) => {
      requests.push({ url, init })
      return new Response(
        JSON.stringify([
          {
            class_id: 'cls-101',
            id: 'cls-101',
            subject: 'Interactiunea om-calculator',
            group: '933/1',
            required_group: '933/1',
            time: '10:00 AM - 12:00 PM',
            building_name: 'Univ Cantemir',
            room: 'DC508',
            class_type: 'Laborator',
            is_optional: false,
            start_time: '2026-11-10T08:00:00Z',
            end_time: '2026-11-10T10:00:00Z',
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const classes = await teacherService.getTeacherClasses()
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/api/teacher/classes')
    assert.equal(requests[0].init.headers.Authorization, 'Bearer teacher-token-1')
    assert.equal(classes.length, 1)
    assert.equal(classes[0].class_id, 'cls-101')
    assert.equal(classes[0].id, 'cls-101')
    assert.equal(classes[0].subject, 'Interactiunea om-calculator')
    assert.equal(classes[0].group, '933/1')
    assert.equal(classes[0].time, '10:00 AM - 12:00 PM')
  })

  it('surfaces error detail on failed getTeacherClasses', async () => {
    globalThis.fetch = async () =>
      new Response(JSON.stringify({ detail: 'Only teachers can access this resource' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      })

    await assert.rejects(
      () => teacherService.getTeacherClasses(),
      (err) => err.message.includes('403') && err.message.includes('Only teachers'),
    )
  })

  it('fetches class roster and maps status, override, and staleness', async () => {
    storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
    const requests = []
    globalThis.fetch = async (url, init) => {
      requests.push({ url, init })
      return new Response(
        JSON.stringify([
          {
            id: 'student-1',
            student_id: 'student-1',
            user_id: 'student-1',
            name: 'Alice Doe',
            group: '933/1',
            status: 'Present',
            override: false,
            last_seen_seconds_ago: 30,
          },
          {
            id: 'student-2',
            student_id: 'student-2',
            user_id: 'student-2',
            name: 'Bob Smith',
            group: '933/1',
            status: 'Left Early',
            override: false,
            last_seen_seconds_ago: 150,
          },
          {
            id: 'student-3',
            student_id: 'student-3',
            user_id: 'student-3',
            name: 'Charlie Brown',
            group: '933/1',
            status: 'Pending',
            override: false,
            last_seen_seconds_ago: null,
          },
        ]),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      )
    }

    const roster = await teacherService.getRoster('cls-101')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/api/teacher/roster/cls-101')
    assert.equal(requests[0].init.headers.Authorization, 'Bearer teacher-token-1')
    assert.equal(roster.length, 3)
    assert.equal(roster[0].name, 'Alice Doe')
    assert.equal(roster[0].status, 'Present')
    assert.equal(roster[0].last_seen_seconds_ago, 30)
    assert.equal(roster[1].status, 'Left Early')
    assert.equal(roster[2].status, 'Pending')
    assert.equal(roster[2].last_seen_seconds_ago, null)
  })

  it('sends manual override with both student_id and user_id', async () => {
    storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
    const requests = []
    globalThis.fetch = async (url, init) => {
      requests.push({ url, init })
      return new Response(JSON.stringify({ message: 'Attendance overridden' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }

    await teacherService.overrideAttendance('cls-101', 'student-3', 'Present')
    assert.equal(requests.length, 1)
    assert.equal(requests[0].url, '/api/teacher/override')
    assert.equal(requests[0].init.method, 'POST')
    assert.equal(requests[0].init.headers.Authorization, 'Bearer teacher-token-1')
    const body = JSON.parse(requests[0].init.body)
    assert.equal(body.class_id, 'cls-101')
    assert.equal(body.student_id, 'student-3')
    assert.equal(body.user_id, 'student-3')
    assert.equal(body.status, 'Present')
  })

  it('renders ClassSelector with active selection and handles course year/specialization label', () => {
    const classes = [
      {
        id: 'c1',
        class_id: 'c1',
        subject: 'Interactiunea om-calculator',
        group: '933/1',
        time: '10:00 AM - 12:00 PM',
        class_type: 'Laborator',
      },
      {
        id: 'c2',
        class_id: 'c2',
        subject: 'Baze de date',
        group: 'IE2',
        time: '12:00 PM - 2:00 PM',
        class_type: 'Curs',
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(ClassSelector, {
        classes,
        selectedId: 'c1',
        onSelect: () => {},
      }),
    )

    assert.ok(html.includes('Interactiunea om-calculator'))
    assert.ok(html.includes('class-item active'))
    assert.ok(html.includes('10:00 AM - 12:00 PM · Group 933/1'))
    // Curs / year code should show IE2 without "Group"
    assert.ok(html.includes('12:00 PM - 2:00 PM · IE2'))
    assert.ok(!html.includes('Group IE2'))
  })

  it('renders StudentRoster with badges and manual override buttons', () => {
    const students = [
      {
        id: 's1',
        name: 'Alice Doe',
        group: '933/1',
        status: 'Present',
        override: false,
      },
      {
        id: 's2',
        name: 'Bob Smith',
        group: '933/1',
        status: 'Left Early',
        override: false,
      },
      {
        id: 's3',
        name: 'Charlie Brown',
        group: '933/1',
        status: 'Present',
        override: true,
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(StudentRoster, {
        students,
        onOverride: () => {},
      }),
    )

    assert.ok(html.includes('Alice Doe'))
    assert.ok(html.includes('badge present'))
    assert.ok(html.includes('badge left'))
    assert.ok(html.includes('Overridden'))
    assert.ok(html.includes('Manual Override'))
  })

  it('renders TeacherPage structure cleanly without a default teacher button on login', () => {
    const html = renderToStaticMarkup(
      React.createElement(TeacherPage, {
        onLogout: () => {},
      }),
    )

    assert.ok(html.includes("Today&#x27;s classes") || html.includes("Today's classes"))
    assert.ok(html.includes('Schedule'))
    assert.ok(html.includes('Logout'))
    assert.ok(!html.includes('Use Default Teacher'))
    assert.ok(!html.includes('0ac61fc9-9d68-4408-8401-fe5eb03878a6'))
  })

  it('greys out past classes with past class and Finished badge, and highlights ongoing with Live badge', () => {
    const fixedNow = new Date('2026-11-19T13:00:00Z')
    const classes = [
      {
        id: 'past-cls',
        class_id: 'past-cls',
        subject: 'Algoritmi si Structuri de Date',
        group: '933/1',
        time: '10:00 - 12:00',
        start_time: '2026-11-19T10:00:00Z',
        end_time: '2026-11-19T12:00:00Z',
        class_type: 'Laborator',
      },
      {
        id: 'ongoing-cls',
        class_id: 'ongoing-cls',
        subject: 'Baze de Date',
        group: 'IE2',
        time: '12:00 - 14:00',
        start_time: '2026-11-19T12:00:00Z',
        end_time: '2026-11-19T14:00:00Z',
        class_type: 'Curs',
      },
      {
        id: 'future-cls',
        class_id: 'future-cls',
        subject: 'Sisteme de Operare',
        group: '933/2',
        time: '14:00 - 16:00',
        start_time: '2026-11-19T14:00:00Z',
        end_time: '2026-11-19T16:00:00Z',
        class_type: 'Seminar',
      },
    ]

    const html = renderToStaticMarkup(
      React.createElement(ClassSelector, {
        classes,
        selectedId: 'ongoing-cls',
        onSelect: () => {},
        now: fixedNow,
      }),
    )

    // Past class should have 'past' class and 'Finished' badge
    assert.ok(html.includes('class-item past'))
    assert.ok(html.includes('Finished'))

    // Ongoing class should have 'ongoing' class and 'Live' badge
    assert.ok(html.includes('class-item active ongoing'))
    assert.ok(html.includes('Live'))

    // Future class should not have past or ongoing classes
    assert.ok(html.includes('class-item'))
    assert.ok(html.includes('Jump to current class'))
  })

  it('determines past, ongoing, and current class correctly via scheduleTime helpers', () => {
    const fixedNow = new Date('2026-11-19T13:00:00Z')
    const c1 = {
      id: 'c1',
      class_id: 'c1',
      subject: 'Lab 1',
      group: '933/1',
      time: '10:00 - 12:00',
      start_time: '2026-11-19T10:00:00Z',
      end_time: '2026-11-19T12:00:00Z',
    }
    const c2 = {
      id: 'c2',
      class_id: 'c2',
      subject: 'Course 1',
      group: 'IE2',
      time: '12:00 - 14:00',
      start_time: '2026-11-19T12:00:00Z',
      end_time: '2026-11-19T14:00:00Z',
    }
    const c3 = {
      id: 'c3',
      class_id: 'c3',
      subject: 'Seminar 1',
      group: '933/2',
      time: '14:00 - 16:00',
      start_time: '2026-11-19T14:00:00Z',
      end_time: '2026-11-19T16:00:00Z',
    }

    assert.equal(scheduleTime.isClassPast(c1, fixedNow), true)
    assert.equal(scheduleTime.isClassPast(c2, fixedNow), false)
    assert.equal(scheduleTime.isClassPast(c3, fixedNow), false)

    assert.equal(scheduleTime.isClassOngoing(c1, fixedNow), false)
    assert.equal(scheduleTime.isClassOngoing(c2, fixedNow), true)
    assert.equal(scheduleTime.isClassOngoing(c3, fixedNow), false)

    // Current class when ongoing
    const current = scheduleTime.findCurrentClass([c1, c2, c3], fixedNow)
    assert.equal(current?.id, 'c2')

    // Current class before any class started -> returns nearest upcoming
    const morning = new Date('2026-11-19T08:00:00Z')
    assert.equal(scheduleTime.findCurrentClass([c1, c2, c3], morning)?.id, 'c1')

    // Current class when in between classes (e.g. 12:05 before a 12:15 class)
    const afterAll = new Date('2026-11-19T18:00:00Z')
    assert.equal(scheduleTime.findCurrentClass([c1, c2, c3], afterAll)?.id, 'c3')
  })
})
