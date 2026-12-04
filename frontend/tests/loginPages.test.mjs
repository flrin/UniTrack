import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let TeacherLoginForm
let StudentConfigForm

describe('login pages', () => {
  before(async () => {
    server = await createTestViteServer()
    TeacherLoginForm = (await server.ssrLoadModule('/src/components/TeacherLoginForm.tsx')).default
    StudentConfigForm = (await server.ssrLoadModule('/src/components/StudentConfigForm.tsx')).default
  })

  after(async () => {
    await server.close()
  })

  it('renders the teacher sign-in page with its own ID field and a way back', () => {
    const html = renderToStaticMarkup(
      React.createElement(TeacherLoginForm, { onSignedIn: () => {}, onBack: () => {} }),
    )
    assert.match(html, /id="teacher-token"/)
    assert.match(html, /Sign in to your classes/)
    assert.match(html, /← Back/)
    assert.doesNotMatch(html, /Connect as Teacher/)
  })

  it('renders Student Setup with a way back to the role chooser', () => {
    const html = renderToStaticMarkup(
      React.createElement(StudentConfigForm, { onSaved: () => {}, onBack: () => {} }),
    )
    assert.match(html, /← Back/)
    assert.match(html, /id="student-token"/)
  })
})
