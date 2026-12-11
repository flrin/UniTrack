import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

// The native shell reuses the web code paths. These tests cover the web fallbacks, the pure helpers
// the native code relies on, and the resume logic. The Capacitor plugins themselves need a device.

let server
let native
let external
let dialogs
let files
let keyValue
let background
let wsClient
let calendarCard
let roleChooser

before(async () => {
  server = await createTestViteServer()
  native = await server.ssrLoadModule('/src/platform/native.ts')
  external = await server.ssrLoadModule('/src/platform/external.ts')
  dialogs = await server.ssrLoadModule('/src/platform/dialogs.ts')
  files = await server.ssrLoadModule('/src/platform/files.ts')
  keyValue = await server.ssrLoadModule('/src/services/keyValueStore.ts')
  background = await server.ssrLoadModule('/src/services/backgroundAttendance.ts')
  wsClient = await server.ssrLoadModule('/src/services/wsClient.ts')
  calendarCard = await server.ssrLoadModule('/src/components/CalendarSubscriptionCard.tsx')
  roleChooser = await server.ssrLoadModule('/src/components/RoleChooser.tsx')
})

after(async () => {
  await server.close()
})

beforeEach(() => {
  installWindowStorage()
})

/** Replaces Date.now for the duration of a test, so staleness checks are deterministic. */
function fakeClock(start) {
  const realNow = Date.now
  let current = start
  Date.now = () => current
  return {
    set(value) {
      current = value
    },
    restore() {
      Date.now = realNow
    },
  }
}

function fakeSocket() {
  return {
    sent: [],
    closed: false,
    onopen: null,
    onmessage: null,
    onclose: null,
    send(data) {
      this.sent.push(data)
    },
    close() {
      this.closed = true
    },
  }
}

describe('web fallbacks', () => {
  it('reports the web build as not native', () => {
    assert.equal(native.isNativeApp(), false)
  })

  it('opens external links in a new tab with noopener', async () => {
    const calls = []
    window.open = (...args) => calls.push(args)
    await external.openExternal('https://example.org/resource')
    assert.deepEqual(calls, [['https://example.org/resource', '_blank', 'noopener,noreferrer']])
  })

  it('does not touch the document when installing native link handling on the web', () => {
    assert.equal(globalThis.document, undefined)
    assert.doesNotThrow(() => external.installNativeLinkHandling())
  })

  it('asks with window.confirm and returns the answer', async () => {
    const messages = []
    window.confirm = (message) => {
      messages.push(message)
      return false
    }
    assert.equal(await dialogs.confirmAction('Delete it?'), false)
    assert.deepEqual(messages, ['Delete it?'])
  })

  it('downloads a generated file through an anchor on the web', async () => {
    const link = { href: '', download: '', clicks: 0, click() { this.clicks += 1 }, remove() {} }
    globalThis.document = { createElement: () => link, body: { appendChild() {} } }
    try {
      await files.saveFile({ filename: 'schedule.ics', mimeType: 'text/calendar', content: 'BEGIN:VCALENDAR' })
    } finally {
      delete globalThis.document
    }
    assert.equal(link.download, 'schedule.ics')
    assert.equal(link.clicks, 1)
    assert.match(link.href, /^blob:/)
  })

  it('keeps key-value entries in localStorage on the web', async () => {
    await keyValue.hydrateKeyValueStore()
    keyValue.writeValue('unitrack.news.last_seen_id', 'news-7')
    assert.equal(window.localStorage.getItem('unitrack.news.last_seen_id'), 'news-7')
    assert.equal(keyValue.readValue('unitrack.news.last_seen_id'), 'news-7')
    keyValue.removeValue('unitrack.news.last_seen_id')
    assert.equal(keyValue.readValue('unitrack.news.last_seen_id'), null)
  })

  it('skips background tracking on the web without loading the plugin', async () => {
    await assert.doesNotReject(background.syncBackgroundAttendance([]))
  })

  it('hides the webcal link when the native apps pass showSubscribeLink false', () => {
    const subscription = { feedUrl: 'https://api.example.org/feed', webcalUrl: 'webcal://api.example.org/feed' }
    const common = {
      subscription,
      role: 'student',
      busy: false,
      notice: null,
      onCopy() {},
      onDownload() {},
      onRegenerate() {},
    }
    const withLink = renderToStaticMarkup(React.createElement(calendarCard.CalendarSubscriptionView, common))
    const withoutLink = renderToStaticMarkup(
      React.createElement(calendarCard.CalendarSubscriptionView, { ...common, showSubscribeLink: false }),
    )
    assert.match(withLink, /webcal:\/\//)
    assert.doesNotMatch(withoutLink, /webcal:\/\//)
    assert.match(withoutLink, /Download \.ics snapshot/)
  })

  it('hides the teacher option when the chooser is told the app is student-only', () => {
    const studentOnly = renderToStaticMarkup(
      React.createElement(roleChooser.default, {
        onChooseStudent() {},
        onChooseTeacher() {},
        showTeacherOption: false,
      }),
    )
    const both = renderToStaticMarkup(
      React.createElement(roleChooser.default, { onChooseStudent() {}, onChooseTeacher() {} }),
    )
    assert.match(both, /I am a teacher/)
    assert.doesNotMatch(studentOnly, /I am a teacher/)
    assert.match(studentOnly, /I am a student/)
  })
})

describe('background attendance config', () => {
  it('posts the plugin body to the check-in endpoint with the class and token', () => {
    const config = background.buildBackgroundConfig({
      url: 'https://api.example.org/api/student/background-checkin',
      token: 'student-uuid',
      classId: 'cls-42',
    })

    assert.equal(config.http.url, 'https://api.example.org/api/student/background-checkin')
    assert.equal(config.http.method, 'POST')
    assert.equal(config.http.rootProperty, '.')
    assert.equal(config.http.autoSync, true)
    assert.deepEqual(config.http.params, { class_id: 'cls-42' })
    assert.deepEqual(config.http.headers, { Authorization: 'Bearer student-uuid' })
  })

  it('asks for always-on location and keeps tracking across app restarts', () => {
    const config = background.buildBackgroundConfig({ url: 'https://x.test/a', token: 't', classId: 'c' })

    assert.equal(config.geolocation.locationAuthorizationRequest, 'Always')
    assert.equal(config.app.stopOnTerminate, false)
    assert.equal(config.app.startOnBoot, true)
    assert.equal(config.app.heartbeatInterval, background.BACKGROUND_HEARTBEAT_SECONDS)
    assert.equal(background.BACKGROUND_HEARTBEAT_SECONDS, 60)
  })
})

describe('socket resume', () => {
  function connect(sockets, timers, onResumeRef) {
    return wsClient.connectRealtime({
      path: '/ws/user',
      token: 'student-uuid',
      url: 'ws://unitrack.test/ws/user',
      onMessage() {},
      createSocket() {
        const socket = fakeSocket()
        sockets.push(socket)
        return socket
      },
      setTimer(callback, delayMs) {
        timers.push({ callback, delayMs })
        return timers.length
      },
      clearTimer() {},
      onResume(callback) {
        onResumeRef.callback = callback
        return () => {}
      },
    })
  }

  it('keeps a socket that delivered a frame recently', () => {
    const sockets = []
    const timers = []
    const onResume = {}
    const disconnect = connect(sockets, timers, onResume)
    const clock = fakeClock(1_000_000)
    try {
      sockets[0].onopen({})
      clock.set(1_000_000 + 1_000)
      onResume.callback()
      assert.equal(sockets.length, 1)
      assert.equal(sockets[0].closed, false)
    } finally {
      clock.restore()
      disconnect()
    }
  })

  it('replaces a socket that went silent while the app was suspended', () => {
    const sockets = []
    const timers = []
    const onResume = {}
    const disconnect = connect(sockets, timers, onResume)
    const clock = fakeClock(1_000_000)
    try {
      sockets[0].onopen({})
      clock.set(1_000_000 + wsClient.WS_RESUME_STALE_MS + 1)
      onResume.callback()

      assert.equal(sockets.length, 2, 'a new socket opens at once')
      assert.equal(sockets[0].closed, true)
      assert.equal(sockets[0].onclose, null, 'the old socket cannot schedule a second reconnect')
      assert.equal(timers.length, 0, 'no backoff timer is involved')
    } finally {
      clock.restore()
      disconnect()
    }
  })

  it('does not reopen after the caller disconnected', () => {
    const sockets = []
    const timers = []
    const onResume = {}
    const disconnect = connect(sockets, timers, onResume)
    disconnect()
    onResume.callback()
    assert.equal(sockets.length, 1)
  })
})
