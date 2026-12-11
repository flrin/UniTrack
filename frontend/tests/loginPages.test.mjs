import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let TeacherLoginForm
let StudentConfigForm
let LinkAccountForm

describe('login pages', () => {
  before(async () => {
    server = await createTestViteServer()
    TeacherLoginForm = (await server.ssrLoadModule('/src/components/TeacherLoginForm.tsx')).default
    StudentConfigForm = (await server.ssrLoadModule('/src/components/StudentConfigForm.tsx')).default
    LinkAccountForm = (await server.ssrLoadModule('/src/components/LinkAccountForm.tsx')).default
  })

  after(async () => {
    await server.close()
  })

  it('renders the teacher sign-in page with Microsoft sign-in and a way back, and no ID field', () => {
    const html = renderToStaticMarkup(React.createElement(TeacherLoginForm, { onBack: () => {} }))
    assert.match(html, /Sign in to your classes/)
    assert.match(html, /Sign in with Microsoft/)
    assert.match(html, /← Back/)
    assert.doesNotMatch(html, /id="teacher-token"/)
    assert.doesNotMatch(html, /Connect as Teacher/)
  })

  it('renders Student sign-in first when there is no session, with a way back', () => {
    const html = renderToStaticMarkup(
      React.createElement(StudentConfigForm, { onSaved: () => {}, onBack: () => {} }),
    )
    assert.match(html, /← Back/)
    assert.match(html, /Sign in with Microsoft/)
    assert.match(html, /@stud\.ubbcluj\.ro/)
    assert.doesNotMatch(html, /id="student-token"/)
    assert.doesNotMatch(html, /Paste your student UUID/)
  })

  it('asks for the login ID on the first Microsoft sign-in, for the role that signed in', () => {
    const html = renderToStaticMarkup(
      React.createElement(LinkAccountForm, {
        link: 'link-token',
        role: 'teacher',
        onLinked: () => {},
        onCancel: () => {},
      }),
    )
    assert.match(html, /Link your teacher account/)
    assert.match(html, /id="link-user-id"/)
    assert.match(html, /Link and continue/)
  })
})
