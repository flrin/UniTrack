import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let wsClient
let broadcastUtils
let broadcastService
let panelModule
let feedModule
let originalFetch
let storage

const ITEM_ROOM = {
  id: 'b-room',
  class_session_id: 's-lab',
  subject: 'Baze de date',
  category: 'room_change',
  message: 'Laboratorul se muta in DC504.',
  apply_schedule_override: true,
  original_room: 'DC508',
  new_room: 'DC504',
  delay_minutes: null,
  is_cancelled: false,
  created_at: '2026-11-09T07:00:00Z',
}

const ITEM_NOTICE = {
  id: 'b-notice',
  class_session_id: 's-lab',
  subject: 'Baze de date',
  category: 'general',
  message: 'Adu laptopul.',
  apply_schedule_override: false,
  original_room: 'DC508',
  new_room: null,
  delay_minutes: null,
  is_cancelled: false,
  created_at: '2026-11-09T06:00:00Z',
}

const ROOM_DC504 = {
  room_code: 'DC504',
  building_name: 'Dorobantilor 31',
  building_group: 'Dorobantilor',
  target_lat: 46.77,
  target_lng: 23.62,
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

class FakeSocket {
  static instances = []

  constructor(url) {
    this.url = url
    this.sent = []
    this.closed = false
    this.onopen = null
    this.onmessage = null
    this.onclose = null
    FakeSocket.instances.push(this)
  }

  send(data) {
    this.sent.push(data)
  }

  close() {
    this.closed = true
  }
}

function panelProps(overrides = {}) {
  return {
    broadcasts: [ITEM_ROOM, ITEM_NOTICE],
    loadError: null,
    rooms: [ROOM_DC504],
    draft: broadcastUtils.EMPTY_DRAFT,
    busy: false,
    formError: null,
    status: null,
    onDraftChange: () => {},
    onSubmit: () => {},
    onDelete: () => {},
    ...overrides,
  }
}

describe('Teacher broadcasts: sockets, service, utilities, and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    wsClient = await server.ssrLoadModule('/src/services/wsClient.ts')
    broadcastUtils = await server.ssrLoadModule('/src/utils/broadcasts.ts')
    broadcastService = await server.ssrLoadModule('/src/services/broadcastService.ts')
    panelModule = await server.ssrLoadModule('/src/components/TeacherBroadcastPanel.tsx')
    feedModule = await server.ssrLoadModule('/src/components/BroadcastFeed.tsx')
  })

  beforeEach(() => {
    storage = installWindowStorage()
    FakeSocket.instances.length = 0
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('WebSocket client', () => {
    it('builds ws and wss URLs from the page origin or the API base', () => {
      assert.equal(
        wsClient.buildWebSocketUrl('/ws/user', { protocol: 'https:', host: 'unitrack.test' }, ''),
        'wss://unitrack.test/ws/user',
      )
      assert.equal(
        wsClient.buildWebSocketUrl('ws/session/s1', { protocol: 'http:', host: 'localhost:5173' }, ''),
        'ws://localhost:5173/ws/session/s1',
      )
      assert.equal(
        wsClient.buildWebSocketUrl('/ws/user', null, 'https://api.example.org/'),
        'wss://api.example.org/ws/user',
      )
      assert.equal(wsClient.buildWebSocketUrl('/ws/user', null, ''), '/ws/user')
    })

    it('backs off 1, 2, 4, 8, then 15 seconds', () => {
      const delays = [0, 1, 2, 3, 4, 5].map((attempt) => wsClient.nextReconnectDelay(attempt))
      assert.deepEqual(delays, [1000, 2000, 4000, 8000, 15000, 15000])
    })

    it('parses envelopes and ignores pong, error frames, and junk', () => {
      const envelope = wsClient.parseEnvelope(
        JSON.stringify({ type: 'broadcast.created', class_id: 's-lab', payload: { id: 'b1' }, timestamp: 't' }),
      )
      assert.equal(envelope.type, 'broadcast.created')
      assert.equal(envelope.class_id, 's-lab')
      assert.equal(wsClient.parseEnvelope(JSON.stringify({ type: 'pong' })), null)
      assert.equal(wsClient.parseEnvelope(JSON.stringify({ type: 'error', detail: 'Unauthorized' })), null)
      assert.equal(wsClient.parseEnvelope('not json'), null)
      assert.equal(wsClient.parseEnvelope(42), null)
    })

    it('sends the token as the first frame, pings, and delivers envelopes', () => {
      const received = []
      const statuses = []
      const disconnect = wsClient.connectRealtime({
        url: 'ws://test/ws/user',
        token: 'tok-1',
        onMessage: (event) => received.push(event),
        onStatusChange: (status) => statuses.push(status),
        createSocket: (url) => new FakeSocket(url),
        setTimer: () => null,
        clearTimer: () => {},
      })
      const socket = FakeSocket.instances[0]
      socket.onopen({})
      assert.deepEqual(JSON.parse(socket.sent[0]), { type: 'auth', token: 'tok-1' })

      socket.onmessage({ data: JSON.stringify({ type: 'broadcast.created', class_id: 's-lab', payload: { id: 'b1' }, timestamp: 't' }) })
      socket.onmessage({ data: JSON.stringify({ type: 'pong' }) })
      assert.equal(received.length, 1)
      assert.equal(received[0].payload.id, 'b1')
      assert.deepEqual(statuses, ['connecting', 'open'])

      disconnect()
      assert.equal(socket.closed, true)
    })

    it('reconnects after a drop with backoff, and stops after an auth rejection', () => {
      const timers = []
      const disconnect = wsClient.connectRealtime({
        url: 'ws://test/ws/user',
        token: 'tok-1',
        onMessage: () => {},
        createSocket: (url) => new FakeSocket(url),
        setTimer: (callback, delayMs) => {
          timers.push({ callback, delayMs })
          return timers.length
        },
        clearTimer: () => {},
      })
      FakeSocket.instances[0].onopen({})
      FakeSocket.instances[0].onclose({ code: 1006 })
      assert.equal(timers.length, 1)
      assert.equal(timers[0].delayMs, 1000)

      timers[0].callback()
      assert.equal(FakeSocket.instances.length, 2)
      FakeSocket.instances[1].onclose({ code: 4001 })
      assert.equal(timers.length, 1, 'a rejected token is not retried')
      disconnect()
    })

    it('gives up after repeated quick failures instead of retrying forever', () => {
      let pending = null
      let scheduled = 0
      const disconnect = wsClient.connectRealtime({
        url: 'ws://test/ws/session/s1',
        token: 'tok-1',
        onMessage: () => {},
        createSocket: (url) => new FakeSocket(url),
        setTimer: (callback) => {
          pending = callback
          scheduled += 1
          return scheduled
        },
        clearTimer: () => {},
      })
      // Each socket opens and closes at once, so the backoff never resets.
      for (let i = 0; i <= wsClient.WS_MAX_ATTEMPTS; i++) {
        pending = null
        const current = FakeSocket.instances.at(-1)
        current.onopen({})
        current.onclose({ code: 1006 })
        if (pending === null) break
        pending()
      }
      assert.equal(scheduled, wsClient.WS_MAX_ATTEMPTS)
      assert.equal(pending, null, 'no reconnect is scheduled after the last allowed attempt')
      disconnect()
    })

    it('disconnect cancels a pending reconnect', () => {
      const cleared = []
      const disconnect = wsClient.connectRealtime({
        url: 'ws://test/ws/user',
        token: 'tok-1',
        onMessage: () => {},
        createSocket: (url) => new FakeSocket(url),
        setTimer: () => 'handle-1',
        clearTimer: (handle) => cleared.push(handle),
      })
      FakeSocket.instances[0].onclose({ code: 1006 })
      disconnect()
      assert.deepEqual(cleared, ['handle-1'])
    })
  })

  describe('request shape and parsing', () => {
    it('parses broadcasts and rejects malformed ones', () => {
      const parsed = broadcastService.parseBroadcastItem(ITEM_ROOM)
      assert.equal(parsed.new_room, 'DC504')
      assert.equal(parsed.apply_schedule_override, true)
      assert.equal(broadcastService.parseBroadcastItem({ ...ITEM_ROOM, category: 'party' }), null)
      assert.equal(broadcastService.parseBroadcastItem({ ...ITEM_ROOM, apply_schedule_override: 'yes' }), null)
      assert.equal(broadcastService.parseBroadcastItem(null), null)
    })

    it('loads a class’s broadcasts with the bearer token and drops malformed items', async () => {
      const calls = []
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), headers: init.headers })
        return jsonResponse([ITEM_ROOM, { id: 'broken' }])
      }
      const items = await broadcastService.getTeacherBroadcasts('s-lab', { token: 'tok-1' })
      assert.equal(items.length, 1)
      assert.ok(calls[0].url.endsWith('/api/teacher/broadcasts/s-lab'))
      assert.equal(calls[0].headers.Authorization, 'Bearer tok-1')
      globalThis.fetch = originalFetch
    })

    it('creates a broadcast and returns the saved item', async () => {
      let sent = null
      globalThis.fetch = async (url, init) => {
        sent = { url: String(url), method: init.method, body: JSON.parse(init.body) }
        return jsonResponse(ITEM_ROOM, 201)
      }
      const saved = await broadcastService.createTeacherBroadcast(
        { class_id: 's-lab', category: 'room_change', message: 'x', apply_schedule_override: true, new_room: 'DC504' },
        { token: 't' },
      )
      assert.equal(saved.id, 'b-room')
      assert.equal(sent.method, 'POST')
      assert.ok(sent.url.endsWith('/api/teacher/broadcasts'))
      assert.equal(sent.body.new_room, 'DC504')
      globalThis.fetch = originalFetch
    })

    it('surfaces the server detail when a create is rejected', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: "Unknown room 'XX'" }, 422)
      await assert.rejects(
        broadcastService.createTeacherBroadcast(
          { class_id: 's-lab', category: 'room_change', message: 'x', apply_schedule_override: true, new_room: 'XX' },
          { token: 't' },
        ),
        /Unknown room/,
      )
      globalThis.fetch = originalFetch
    })

    it('deletes a broadcast and reports whether the schedule reverted', async () => {
      let method = null
      globalThis.fetch = async (url, init) => {
        method = init.method
        return jsonResponse({ id: 'b-room', reverted: true })
      }
      const outcome = await broadcastService.deleteTeacherBroadcast('b-room', { token: 't' })
      assert.equal(method, 'DELETE')
      assert.deepEqual(outcome, { id: 'b-room', reverted: true })
      globalThis.fetch = originalFetch
    })

    it('loads the student feed', async () => {
      let url = null
      globalThis.fetch = async (requested) => {
        url = String(requested)
        return jsonResponse([ITEM_ROOM])
      }
      const items = await broadcastService.getStudentBroadcasts({ token: 't' })
      assert.equal(items.length, 1)
      assert.ok(url.endsWith('/api/student/broadcasts'))
      globalThis.fetch = originalFetch
    })
  })

  describe('composer rules and labels', () => {
    // Module values load in `before()`, so read them inside each test rather than at describe time.
    const buildBroadcastBody = (draft) => broadcastUtils.buildBroadcastBody(draft)
    const withDraft = (patch) => ({ ...broadcastUtils.EMPTY_DRAFT, message: 'Atentie', ...patch })

    it('builds a plain notice without any schedule fields', () => {
      const result = buildBroadcastBody({ ...broadcastUtils.EMPTY_DRAFT, message: '  Salut  ', applyToSchedule: true })
      assert.deepEqual(result, {
        ok: true,
        body: { category: 'general', message: 'Salut', apply_schedule_override: false },
      })
    })

    it('rejects blank and overlong messages', () => {
      assert.equal(buildBroadcastBody(broadcastUtils.EMPTY_DRAFT).ok, false)
      const long = buildBroadcastBody(withDraft({ message: 'a'.repeat(501) }))
      assert.equal(long.ok, false)
    })

    it('sends a room change with its room only when the schedule is updated', () => {
      const missing = buildBroadcastBody(withDraft({ preset: 'room_change', applyToSchedule: true }))
      assert.equal(missing.ok, false)

      const applied = buildBroadcastBody(withDraft({ preset: 'room_change', applyToSchedule: true, newRoom: 'DC504' }))
      assert.deepEqual(applied.body, {
        category: 'room_change',
        message: 'Atentie',
        apply_schedule_override: true,
        new_room: 'DC504',
      })

      const messageOnly = buildBroadcastBody(withDraft({ preset: 'room_change', newRoom: 'DC504' }))
      assert.deepEqual(messageOnly.body, {
        category: 'room_change',
        message: 'Atentie',
        apply_schedule_override: false,
      })
    })

    it('accepts delays from 1 to 240 whole minutes only', () => {
      const delay = (value) =>
        buildBroadcastBody(withDraft({ preset: 'delayed_start', applyToSchedule: true, delayMinutes: value }))
      assert.equal(delay('0').ok, false)
      assert.equal(delay('241').ok, false)
      assert.equal(delay('1.5').ok, false)
      assert.equal(delay('').ok, false)
      assert.equal(delay('45').body.delay_minutes, 45)
    })

    it('cancels without room or delay fields', () => {
      const result = buildBroadcastBody(withDraft({ preset: 'cancelled', applyToSchedule: true }))
      assert.deepEqual(result.body, {
        category: 'cancelled',
        message: 'Atentie',
        apply_schedule_override: true,
      })
    })

    it('names the applied effect in headlines and titles', () => {
      assert.equal(broadcastUtils.broadcastHeadline(ITEM_ROOM), 'Moved to room DC504')
      assert.equal(broadcastUtils.broadcastHeadline({ ...ITEM_ROOM, apply_schedule_override: false }), 'Room change')
      assert.equal(
        broadcastUtils.broadcastHeadline({ ...ITEM_NOTICE, category: 'cancelled', is_cancelled: false }),
        'Cancellation',
      )
      assert.equal(broadcastUtils.broadcastTitle(ITEM_ROOM), 'Baze de date: Moved to room DC504')
      assert.equal(broadcastUtils.broadcastTone(ITEM_NOTICE), 'neutral')
      assert.equal(broadcastUtils.broadcastTone(ITEM_ROOM), 'info')
    })

    it('builds schedule badges for moved, delayed, and cancelled classes', () => {
      const labels = (item) => broadcastUtils.scheduleBadges(item).map((badge) => badge.label)
      assert.deepEqual(labels({ room: 'DC504', scheduled_room: 'DC508', delay_minutes: 15 }), [
        'Moved to DC504',
        'Delayed +15 min',
      ])
      assert.deepEqual(labels({ room: 'DC508', scheduled_room: 'DC508', is_cancelled: true }), ['Cancelled'])
      assert.deepEqual(labels({ room: 'DC508', scheduled_room: 'DC508', delay_minutes: 0 }), [])
    })

    it('formats times in campus time and handles bad input', () => {
      // 07:00 UTC is 09:00 in Bucharest.
      assert.ok(broadcastUtils.formatBroadcastTime('2026-11-09T07:00:00Z').includes('09:00'))
      assert.equal(broadcastUtils.formatBroadcastTime('not a date'), '')
    })
  })

  describe('rendering', () => {
    it('composer shows the presets and the room picker only for an applied room change', () => {
      const messageOnly = renderToStaticMarkup(
        React.createElement(panelModule.BroadcastPanelView, panelProps({
          draft: { ...broadcastUtils.EMPTY_DRAFT, preset: 'room_change', applyToSchedule: false },
        })),
      )
      for (const label of ['Notice', 'Room change', 'Delayed start', 'Cancel class']) {
        assert.ok(messageOnly.includes(`>${label}</button>`), `missing preset ${label}`)
      }
      assert.ok(messageOnly.includes('Also move the class to another room'))
      assert.ok(!messageOnly.includes('New room'))

      const applied = renderToStaticMarkup(
        React.createElement(panelModule.BroadcastPanelView, panelProps({
          draft: { ...broadcastUtils.EMPTY_DRAFT, preset: 'room_change', applyToSchedule: true },
        })),
      )
      assert.ok(applied.includes('New room'))
      assert.ok(applied.includes('DC504 · Dorobantilor 31'))
    })

    it('list shows loading, empty, and populated states with delete controls', () => {
      const loading = renderToStaticMarkup(
        React.createElement(panelModule.BroadcastPanelView, panelProps({ broadcasts: null })),
      )
      assert.ok(loading.includes('Loading broadcasts'))

      const empty = renderToStaticMarkup(
        React.createElement(panelModule.BroadcastPanelView, panelProps({ broadcasts: [] })),
      )
      assert.ok(empty.includes('No active broadcasts for this class.'))

      const populated = renderToStaticMarkup(React.createElement(panelModule.BroadcastPanelView, panelProps()))
      assert.ok(populated.includes('Moved to room DC504'))
      assert.equal(populated.split('>Delete</button>').length - 1, 2)
    })

    it('student feed renders nothing when empty and names the applied effect', () => {
      assert.equal(
        renderToStaticMarkup(React.createElement(feedModule.default, { items: [] })),
        '',
      )
      const markup = renderToStaticMarkup(React.createElement(feedModule.default, { items: [ITEM_ROOM] }))
      assert.ok(markup.includes('Teacher announcements'))
      assert.ok(markup.includes('Moved to room DC504'))
      assert.ok(markup.includes('Laboratorul se muta in DC504.'))
    })
  })
})
