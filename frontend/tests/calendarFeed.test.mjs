import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let service
let card
let originalFetch

const sourceOf = (relativePath) => readFileSync(new URL(`../${relativePath}`, import.meta.url), 'utf8')

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const TOKEN = 'k3Jw_Qx9aPZ-test-token'
const SUBSCRIPTION_RAW = {
  calendar_token: TOKEN,
  feed_url: `https://unitrack.example/api/calendar/${TOKEN}.ics`,
  webcal_url: `webcal://unitrack.example/api/calendar/${TOKEN}.ics`,
}

const subscription = {
  calendarToken: TOKEN,
  feedUrl: `https://unitrack.example/api/calendar/${TOKEN}.ics`,
  webcalUrl: `webcal://unitrack.example/api/calendar/${TOKEN}.ics`,
}

describe('Calendar feed', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    service = await server.ssrLoadModule('/src/services/calendarFeedService.ts')
    card = await server.ssrLoadModule('/src/components/CalendarSubscriptionCard.tsx')
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('parsing', () => {
    it('maps the snake_case response to the subscription shape', () => {
      assert.deepEqual(service.parseCalendarSubscription(SUBSCRIPTION_RAW), subscription)
    })

    it('rejects a response without a token or the URLs', () => {
      assert.equal(service.parseCalendarSubscription({ feed_url: 'x', webcal_url: 'y' }), null)
      assert.equal(service.parseCalendarSubscription({ calendar_token: '', feed_url: 'x', webcal_url: 'y' }), null)
      assert.equal(service.parseCalendarSubscription({ calendar_token: TOKEN }), null)
      assert.equal(service.parseCalendarSubscription('nope'), null)
    })
  })

  describe('service requests', () => {
    it('fetches the link with the Bearer header and rotates it with POST', async () => {
      const calls = []
      globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), method: init.method ?? 'GET', auth: init.headers?.Authorization })
        return jsonResponse(SUBSCRIPTION_RAW)
      }
      try {
        const loaded = await service.getCalendarSubscription({ token: 'student-1' })
        assert.deepEqual(loaded, subscription)
        const rotated = await service.rotateCalendarSubscription({ token: 'student-1' })
        assert.deepEqual(rotated, subscription)
      } finally {
        globalThis.fetch = originalFetch
      }
      assert.deepEqual(calls[0], { url: '/api/calendar/token', method: 'GET', auth: 'Bearer student-1' })
      assert.deepEqual(calls[1], { url: '/api/calendar/token/rotate', method: 'POST', auth: 'Bearer student-1' })
    })

    it('shows the server message when the request fails', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: 'Missing or invalid Authorization header' }, 401)
      try {
        await assert.rejects(service.getCalendarSubscription({ token: '' }), /HTTP 401.*Missing or invalid Authorization header/)
      } finally {
        globalThis.fetch = originalFetch
      }
    })

    it('downloads the feed as a snapshot without a login header', async () => {
      const calls = []
      globalThis.fetch = async (url, init = {}) => {
        calls.push({ url: String(url), auth: init.headers?.Authorization })
        return new Response('BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n', {
          status: 200,
          headers: { 'Content-Type': 'text/calendar; charset=utf-8' },
        })
      }
      try {
        const blob = await service.fetchCalendarSnapshot(subscription.feedUrl)
        assert.equal(await blob.text(), 'BEGIN:VCALENDAR\r\nEND:VCALENDAR\r\n')
      } finally {
        globalThis.fetch = originalFetch
      }
      assert.deepEqual(calls, [{ url: subscription.feedUrl, auth: undefined }])
    })
  })

  describe('rendering', () => {
    const noop = () => {}

    it('shows the copyable feed URL, the webcal link and the rotate warning', () => {
      const html = renderToStaticMarkup(
        React.createElement(card.CalendarSubscriptionView, {
          subscription,
          role: 'student',
          busy: false,
          notice: null,
          onCopy: noop,
          onDownload: noop,
          onRegenerate: noop,
        }),
      )
      assert.match(html, /value="https:\/\/unitrack\.example\/api\/calendar\/k3Jw_Qx9aPZ-test-token\.ics"/)
      assert.match(html, /href="webcal:\/\/unitrack\.example\/api\/calendar\/k3Jw_Qx9aPZ-test-token\.ics"/)
      assert.match(html, /Copy feed URL/)
      assert.match(html, /Download \.ics snapshot/)
      assert.match(html, /Regenerate Link \(Revoke Old\)/)
      assert.match(html, /Old calendar subscriptions will stop syncing/)
      assert.match(html, /Classes &amp; electives/)
      assert.doesNotMatch(html, /Assigned classes/)
    })

    it('lists the teacher items for a teacher link', () => {
      const html = renderToStaticMarkup(
        React.createElement(card.CalendarSubscriptionView, {
          subscription,
          role: 'teacher',
          busy: false,
          notice: 'Feed URL copied.',
          onCopy: noop,
          onDownload: noop,
          onRegenerate: noop,
        }),
      )
      assert.match(html, /Assigned classes \(lectures merged by group\)/)
      assert.match(html, /Exams you publish or teach/)
      assert.match(html, /Feed URL copied\./)
    })

    it('shows a loading line before the link arrives', () => {
      const html = renderToStaticMarkup(React.createElement(card.default, { role: 'student' }))
      assert.match(html, /Loading your calendar link/)
    })
  })

  describe('isolation', () => {
    it('keeps the calendar feed away from check-in and geolocation', () => {
      for (const file of [
        'src/components/CalendarSubscriptionCard.tsx',
        'src/services/calendarFeedService.ts',
        'src/types/calendarFeed.ts',
      ]) {
        const text = sourceOf(file)
        assert.doesNotMatch(text, /from ['"][^'"]*(checkin|geolocation|useAttendanceHeartbeat)/i, file)
        assert.doesNotMatch(text, /navigator\.geolocation|getCurrentPosition|\/api\/student\/checkin/, file)
      }
    })
  })
})
