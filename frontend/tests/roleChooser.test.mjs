import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let RoleChooser
let App

describe('role chooser', () => {
  before(async () => {
    server = await createTestViteServer()
    RoleChooser = (await server.ssrLoadModule('/src/components/RoleChooser.tsx')).default
    App = (await server.ssrLoadModule('/src/App.tsx')).default
  })

  after(async () => {
    await server.close()
  })

  it('offers a student option and a teacher option', () => {
    const html = renderToStaticMarkup(
      React.createElement(RoleChooser, { onChooseStudent: () => {}, onChooseTeacher: () => {} }),
    )
    assert.match(html, /<strong>I am a student<\/strong>/)
    assert.match(html, /<strong>I am a teacher<\/strong>/)
  })

  it('shows the chooser with no saved session and no Teacher View button', () => {
    // No window in this test process, so no student config is saved and the chooser is the first screen.
    const html = renderToStaticMarkup(React.createElement(App))
    assert.match(html, /I am a student/)
    assert.doesNotMatch(html, /Teacher View/)
    assert.doesNotMatch(html, /Student View/)
  })
})
