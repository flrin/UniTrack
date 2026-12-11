import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let authService

/** Puts the test window on the given page, the way the browser would show it. */
function setPage(href) {
  const url = new URL(href)
  globalThis.window.location = {
    origin: url.origin,
    pathname: url.pathname,
    search: url.search,
    hash: url.hash,
    href,
  }
}

describe('sign-in return handling', () => {
  before(async () => {
    server = await createTestViteServer()
    authService = await server.ssrLoadModule('/src/services/authService.ts')
  })

  after(async () => {
    await server.close()
  })

  beforeEach(() => {
    installWindowStorage()
    setPage('http://localhost:5173/auth/callback')
  })

  it('reads a student session from the web callback fragment', () => {
    const result = authService.parseAuthReturn(
      'http://localhost:5173/auth/callback#session=abc.def.ghi&role=student',
    )
    assert.deepEqual(result, { kind: 'session', role: 'student', token: 'abc.def.ghi' })
  })

  it('reads a teacher session the same way', () => {
    const result = authService.parseAuthReturn(
      'http://localhost:5173/auth/callback#session=t.t.t&role=teacher',
    )
    assert.deepEqual(result, { kind: 'session', role: 'teacher', token: 't.t.t' })
  })

  it('reads the link step, which carries the role but no session', () => {
    const result = authService.parseAuthReturn(
      'http://localhost:5173/auth/callback#link=l.l.l&role=student',
    )
    assert.deepEqual(result, { kind: 'link', role: 'student', link: 'l.l.l' })
  })

  it('reads a native return from the app scheme', () => {
    const result = authService.parseAuthReturn(
      'com.unitrack.student://auth/callback#session=n.n.n&role=student',
    )
    assert.deepEqual(result, { kind: 'session', role: 'student', token: 'n.n.n' })
  })

  it('reports the error the backend sends back', () => {
    const result = authService.parseAuthReturn(
      'http://localhost:5173/auth/callback#error=Microsoft%20sign-in%20was%20cancelled',
    )
    assert.deepEqual(result, { kind: 'error', message: 'Microsoft sign-in was cancelled' })
  })

  it('treats a return with no role as an incomplete sign-in, not a session', () => {
    const result = authService.parseAuthReturn('http://localhost:5173/auth/callback#session=abc')
    assert.equal(result.kind, 'error')
  })

  it('ignores every other address, so normal navigation never signs anyone in', () => {
    assert.equal(authService.parseAuthReturn('http://localhost:5173/dashboard#session=abc&role=student'), null)
    assert.equal(authService.parseAuthReturn('https://evil.example/auth/callback#session=abc&role=student'), null)
    assert.equal(authService.parseAuthReturn('http://localhost:5173/auth/callback'), null)
    assert.equal(authService.parseAuthReturn('http://localhost:5173/#teacher'), null)
  })

  it('builds the login route with the return address encoded', () => {
    assert.equal(
      authService.buildLoginPath('com.unitrack.student://auth/callback'),
      '/api/auth/entra/login?return=com.unitrack.student%3A%2F%2Fauth%2Fcallback',
    )
  })

  it('carries a failed sign-in to the next sign-in screen once', () => {
    authService.setPendingAuthError('Use your UBB account')
    assert.equal(authService.takePendingAuthError(), 'Use your UBB account')
    assert.equal(authService.takePendingAuthError(), null)
  })
})
