import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

const TEACHER_KEY = 'unitrack.auth.teacher.token'

let server
let apiClient
let storage

/** Puts the test window on the given URL, the same way the browser would show it. */
function setLocation(href) {
  const url = new URL(href, 'https://unitrack.example')
  globalThis.window.location = { pathname: url.pathname, hash: url.hash, search: url.search }
}

describe('auth token per view', () => {
  before(async () => {
    server = await createTestViteServer()
    apiClient = await server.ssrLoadModule('/src/services/apiClient.ts')
  })

  after(async () => {
    await server.close()
  })

  beforeEach(() => {
    storage = installWindowStorage()
    setLocation('/')
  })

  it('keeps the student ID under the existing key', () => {
    apiClient.saveAuthToken('  student-uuid-1 ')
    assert.equal(storage.getItem(apiClient.AUTH_TOKEN_STORAGE_KEY), 'student-uuid-1')
    assert.equal(apiClient.getAuthToken(), 'student-uuid-1')
  })

  it('stores the teacher ID apart from the student ID', () => {
    apiClient.saveAuthToken('student-uuid-1')
    setLocation('/teacher')
    assert.equal(apiClient.getAuthToken(), null, 'the teacher view must not see the student ID')
    apiClient.saveAuthToken('teacher-uuid-1')
    assert.equal(apiClient.getAuthToken(), 'teacher-uuid-1')
    setLocation('/')
    assert.equal(apiClient.getAuthToken(), 'student-uuid-1', 'the student view keeps its own ID')
    assert.equal(storage.getItem(TEACHER_KEY), 'teacher-uuid-1')
  })

  it('recognises every teacher URL form and nothing else', () => {
    for (const href of ['/teacher', '/teacher/', '/?view=teacher', '/?role=teacher', '/#teacher']) {
      setLocation(href)
      assert.equal(apiClient.currentAuthRole(), 'teacher', href)
    }
    for (const href of ['/', '/?view=student', '/#dashboard']) {
      setLocation(href)
      assert.equal(apiClient.currentAuthRole(), 'student', href)
    }
  })

  it('clears only the ID of the view on screen', () => {
    apiClient.saveAuthToken('student-uuid-1')
    setLocation('/teacher')
    apiClient.saveAuthToken('teacher-uuid-1')
    apiClient.clearAuthToken()
    assert.equal(storage.getItem(TEACHER_KEY), null)
    setLocation('/')
    assert.equal(apiClient.getAuthToken(), 'student-uuid-1')
  })

  it('saves and reads a role token without depending on the view on screen', () => {
    setLocation('/')
    apiClient.saveRoleToken('teacher', ' teacher-session ')
    assert.equal(apiClient.getRoleToken('teacher'), 'teacher-session')
    assert.equal(apiClient.getAuthToken(), null, 'the student view must not see the teacher session')
    apiClient.clearRoleToken('teacher')
    assert.equal(apiClient.getRoleToken('teacher'), null)
  })
})
