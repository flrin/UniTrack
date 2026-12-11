import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryStorage, createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let commuteUtils
let commuteService
let notificationService
let cardModule
let permissionBarModule
let originalFetch
let storage

const LEG = {
  from_class_id: 'c1',
  from_subject: 'Analiza matematica',
  from_building: 'Univ Dimitrie Cantemir',
  from_room: 'DC504',
  from_end_time: '2026-11-10T09:40:00Z',
  to_class_id: 'c2',
  to_subject: 'Mathematica',
  to_building: 'Cladirea FSEGA',
  to_room: 'C310',
  to_start_time: '2026-11-10T10:00:00Z',
  to_lat: 46.7732,
  to_lng: 23.6236,
  gap_minutes: 20,
  distance_meters: 2100,
  walking_minutes: 26,
  bus_minutes: 16,
  recommended_mode: 'bus',
  recommended_minutes: 16,
  buffer_minutes: 5,
  leave_by_time: '2026-11-10T09:55:00Z',
  tight_connection: false,
  source: 'heuristic',
}

const LEG_JSON = { ...LEG }

function at(iso) {
  return Date.parse(iso)
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function installFakeNotification(permission = 'granted') {
  class FakeNotification {
    static permission = permission
    static shown = []
    static async requestPermission() {
      FakeNotification.permission = 'granted'
      return 'granted'
    }
    constructor(title, options) {
      FakeNotification.shown.push({ title, ...options })
    }
  }
  globalThis.window.Notification = FakeNotification
  return FakeNotification
}

describe('Commute alerts and browser notifications', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    commuteUtils = await server.ssrLoadModule('/src/utils/commute.ts')
    commuteService = await server.ssrLoadModule('/src/services/commuteService.ts')
    notificationService = await server.ssrLoadModule('/src/services/notificationService.ts')
    cardModule = await server.ssrLoadModule('/src/components/CommuteAlertCard.tsx')
    permissionBarModule = await server.ssrLoadModule('/src/components/NotificationPermissionBar.tsx')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('state machine and formatting', () => {
    it('moves through upcoming, heads-up, leave-now and ended around leave-by', () => {
      assert.equal(commuteUtils.evaluateCommuteState(LEG, at('2026-11-10T09:49:59Z')), 'upcoming')
      assert.equal(commuteUtils.evaluateCommuteState(LEG, at('2026-11-10T09:50:00Z')), 'heads_up')
      assert.equal(commuteUtils.evaluateCommuteState(LEG, at('2026-11-10T09:54:59Z')), 'heads_up')
      assert.equal(commuteUtils.evaluateCommuteState(LEG, at('2026-11-10T09:55:00Z')), 'leave_now')
      assert.equal(commuteUtils.evaluateCommuteState(LEG, at('2026-11-10T09:59:59Z')), 'leave_now')
      assert.equal(commuteUtils.evaluateCommuteState(LEG, at('2026-11-10T10:00:00Z')), 'ended')
    })

    it('rounds minutes until leave-by up and never goes negative', () => {
      assert.equal(commuteUtils.minutesUntilLeave(LEG, at('2026-11-10T09:52:30Z')), 3)
      assert.equal(commuteUtils.minutesUntilLeave(LEG, at('2026-11-10T09:55:00Z')), 0)
      assert.equal(commuteUtils.minutesUntilLeave(LEG, at('2026-11-10T09:58:00Z')), 0)
    })

    it('formats times and dates in campus time', () => {
      assert.equal(commuteUtils.formatClockTime('2026-11-10T09:59:00Z'), '11:59')
      assert.equal(commuteUtils.formatLeaveByLabel(LEG), 'Leave by 11:55')
      assert.equal(commuteUtils.campusDateKey('2026-11-10T08:00:00Z'), '2026-11-10')
      // 22:30 UTC is 00:30 the next day in Bucharest, so the campus day rolls over.
      assert.equal(commuteUtils.campusDateKey('2026-11-10T22:30:00Z'), '2026-11-11')
    })

    it('builds route, travel, tight-warning and maps strings', () => {
      assert.equal(commuteUtils.formatRoute(LEG), 'Univ Dimitrie Cantemir → Cladirea FSEGA')
      assert.equal(commuteUtils.formatTravelSummary(LEG), '~26 min walk · ~16 min bus')
      assert.equal(
        commuteUtils.formatTightWarning({ ...LEG, gap_minutes: 10 }),
        'Tight gap (10 min gap vs 16 min bus)',
      )
      assert.equal(
        commuteUtils.buildMapsLink(LEG),
        'https://www.google.com/maps/dir/?api=1&destination=46.7732,23.6236',
      )
    })
  })

  describe('commute service', () => {
    it('builds the path with optional date and buffer', () => {
      assert.equal(commuteService.buildCommutesPath(), '/api/student/commutes')
      assert.equal(
        commuteService.buildCommutesPath({ date: '2026-11-10', bufferMinutes: 10 }),
        '/api/student/commutes?date=2026-11-10&buffer_minutes=10',
      )
    })

    it('parses valid legs and rejects malformed ones', () => {
      const parsed = commuteService.parseCommuteLeg(LEG_JSON)
      assert.equal(parsed.to_lat, 46.7732)
      assert.equal(parsed.recommended_mode, 'bus')

      assert.equal(commuteService.parseCommuteLeg({ ...LEG_JSON, recommended_mode: 'taxi' }), null)
      assert.equal(commuteService.parseCommuteLeg({ ...LEG_JSON, to_lat: undefined }), null)
      assert.equal(commuteService.parseCommuteLeg({ ...LEG_JSON, source: 'guess' }), null)
      assert.equal(commuteService.parseCommuteLeg(null), null)
    })

    it('fetches with the bearer token and drops malformed items', async () => {
      const calls = []
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), headers: init.headers })
        return jsonResponse([LEG_JSON, { bad: true }])
      }

      const legs = await commuteService.getStudentCommutes(
        { date: '2026-11-10' },
        { token: 'tok-123' },
      )

      assert.equal(legs.length, 1)
      assert.equal(legs[0].to_class_id, 'c2')
      assert.ok(calls[0].url.includes('/api/student/commutes?date=2026-11-10'))
      assert.equal(calls[0].headers.Authorization, 'Bearer tok-123')
      globalThis.fetch = originalFetch
    })

    it('surfaces the server error detail', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: 'Not authenticated' }, 401)
      await assert.rejects(
        commuteService.getStudentCommutes({}, { token: 'bad' }),
        /Not authenticated/,
      )
      globalThis.fetch = originalFetch
    })
  })

  describe('notifications', () => {
    it('reports unsupported when the Notifications API is absent (SSR and Node)', () => {
      assert.equal(notificationService.getNotificationPermission(), 'unsupported')
      assert.equal(notificationService.sendBrowserNotification('x', { body: 'y', tag: 'z' }), false)
    })

    it('shows at most one notification per leg and kind per campus day', () => {
      const FakeNotification = installFakeNotification('granted')
      const memory = createMemoryStorage()

      assert.equal(
        notificationService.notifyCommuteAlert('warn', LEG, 'Get ready', 'Leave soon', memory),
        true,
      )
      assert.equal(
        notificationService.notifyCommuteAlert('warn', LEG, 'Get ready', 'Leave soon', memory),
        false,
      )
      assert.equal(
        notificationService.notifyCommuteAlert('now', LEG, 'Leave now', 'Go', memory),
        true,
      )
      assert.equal(FakeNotification.shown.length, 2)
      assert.equal(
        FakeNotification.shown[0].tag,
        'commute-warn-c2-2026-11-10-2026-11-10T09:55:00Z',
      )
    })

    it('does not claim the alert while permission is not granted', () => {
      const FakeNotification = installFakeNotification('default')
      const memory = createMemoryStorage()

      assert.equal(
        notificationService.notifyCommuteAlert('now', LEG, 'Leave now', 'Go', memory),
        false,
      )
      assert.equal(FakeNotification.shown.length, 0)

      FakeNotification.permission = 'granted'
      assert.equal(
        notificationService.notifyCommuteAlert('now', LEG, 'Leave now', 'Go', memory),
        true,
      )
    })

    it('prunes claims from other days when claiming', () => {
      const memory = createMemoryStorage()
      memory.setItem('unitrack.notifications.sent', JSON.stringify({ old: '2026-11-09' }))

      assert.equal(notificationService.claimTag('new', '2026-11-10', memory), true)
      assert.deepEqual(JSON.parse(memory.getItem('unitrack.notifications.sent')), {
        new: '2026-11-10',
      })
    })

    it('gives the same weekly class a new tag on the next week', () => {
      const nextWeek = {
        ...LEG,
        to_start_time: '2026-11-17T10:00:00Z',
        leave_by_time: '2026-11-17T09:55:00Z',
      }
      assert.notEqual(
        notificationService.commuteTag('now', LEG),
        notificationService.commuteTag('now', nextWeek),
      )
    })

    it('limits permission prompts to the default state', () => {
      assert.equal(permissionBarModule.shouldShowPermissionPrompt('default'), true)
      assert.equal(permissionBarModule.shouldShowPermissionPrompt('granted'), false)
      assert.equal(permissionBarModule.shouldShowPermissionPrompt('denied'), false)
      assert.equal(permissionBarModule.shouldShowPermissionPrompt('unsupported'), false)
    })
  })

  describe('rendering', () => {
    it('renders the permission bar only when permission is still default', () => {
      assert.equal(renderToStaticMarkup(React.createElement(permissionBarModule.default)), '')

      installFakeNotification('default')
      const markup = renderToStaticMarkup(React.createElement(permissionBarModule.default))
      assert.ok(markup.includes('Enable notifications'))

      globalThis.window.Notification.permission = 'granted'
      assert.equal(renderToStaticMarkup(React.createElement(permissionBarModule.default)), '')
    })

    it('shows loading, empty and error states', () => {
      const view = (props) =>
        renderToStaticMarkup(
          React.createElement(cardModule.CommuteAlertView, {
            active: [],
            error: null,
            loaded: true,
            totalLegs: 0,
            ...props,
          }),
        )

      assert.ok(view({ loaded: false }).includes('Checking commutes'))
      assert.ok(view({ totalLegs: 0 }).includes('No back-to-back classes'))
      assert.ok(view({ totalLegs: 1 }).includes('All commutes for today are done'))

      const errorMarkup = view({ error: 'Network down' })
      assert.ok(errorMarkup.includes('role="alert"'))
      assert.ok(errorMarkup.includes('Network down'))
    })

    it('renders heads-up without a maps link, and leave-now with one', () => {
      const render = (state, minutesToLeave) =>
        renderToStaticMarkup(
          React.createElement(cardModule.CommuteAlertView, {
            active: [{ leg: LEG, state, minutesToLeave }],
            error: null,
            loaded: true,
            totalLegs: 1,
          }),
        )

      const headsUp = render('heads_up', 3)
      assert.ok(headsUp.includes('commute-item--heads_up'))
      assert.ok(headsUp.includes('Get ready to leave in 3 min'))
      assert.equal(headsUp.includes('Open in Maps'), false)

      const leaveNow = render('leave_now', 0)
      assert.ok(leaveNow.includes('Leave now for Mathematica in C310!'))
      assert.ok(leaveNow.includes('Open in Maps'))
      assert.ok(leaveNow.includes('destination=46.7732,23.6236'))
    })

    it('shows the tight-connection pill when the leg is flagged', () => {
      const markup = renderToStaticMarkup(
        React.createElement(cardModule.CommuteAlertView, {
          active: [
            {
              leg: { ...LEG, gap_minutes: 10, tight_connection: true },
              state: 'upcoming',
              minutesToLeave: 40,
            },
          ],
          error: null,
          loaded: true,
          totalLegs: 1,
        }),
      )
      assert.ok(markup.includes('Tight gap (10 min gap vs 16 min bus)'))
    })
  })
})
