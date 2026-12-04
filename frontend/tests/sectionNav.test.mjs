import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let nav
let SectionLayout

function categories() {
  return [
    {
      id: 'alpha',
      label: 'Alpha',
      sections: [
        { id: 'a1', label: 'Alpha one', content: 'CONTENT-A1' },
        { id: 'a2', label: 'Alpha two', content: 'CONTENT-A2' },
      ],
    },
    {
      id: 'beta',
      label: 'Beta',
      sections: [
        { id: 'b1', label: 'Beta one', content: 'CONTENT-B1' },
        { id: 'b2', label: 'Beta two', content: 'CONTENT-B2' },
      ],
    },
    {
      id: 'solo',
      label: 'Solo',
      sections: [{ id: 's1', label: 'Solo only', content: 'CONTENT-S1' }],
    },
  ]
}

describe('section navigation helpers', () => {
  before(async () => {
    server = await createTestViteServer()
    nav = await server.ssrLoadModule('/src/utils/sectionNav.ts')
  })

  after(async () => {
    await server.close()
  })

  it('opens on the first section of the first category', () => {
    assert.equal(nav.defaultSectionId(categories()), 'a1')
    assert.equal(nav.defaultSectionId([]), '')
  })

  it('finds the category that holds a section', () => {
    assert.equal(nav.categoryForSection(categories(), 'b2')?.id, 'beta')
    assert.equal(nav.categoryForSection(categories(), 'missing'), undefined)
  })

  it('keeps a listed section and falls back to the default for an unlisted one', () => {
    assert.equal(nav.resolveSectionId(categories(), 'b1'), 'b1')
    assert.equal(nav.resolveSectionId(categories(), 'elective-verify'), 'a1')
  })

  it('opens a category on its first section', () => {
    assert.equal(nav.firstSectionId(categories()[1]), 'b1')
    assert.equal(nav.firstSectionId({ id: 'empty', label: 'Empty', sections: [] }), '')
  })
})

describe('SectionLayout markup', () => {
  before(async () => {
    server = await createTestViteServer()
    SectionLayout = (await server.ssrLoadModule('/src/components/SectionLayout.tsx')).default
  })

  after(async () => {
    await server.close()
  })

  it('lists every category as a sidebar button', () => {
    const html = renderToStaticMarkup(React.createElement(SectionLayout, { categories: categories() }))
    for (const label of ['Alpha', 'Beta', 'Solo']) {
      assert.match(html, new RegExp(`<button[^>]*>${label}</button>`))
    }
  })

  it('lists the sections of the active category only', () => {
    const html = renderToStaticMarkup(React.createElement(SectionLayout, { categories: categories() }))
    assert.match(html, /<button[^>]*>Alpha one<\/button>/)
    assert.match(html, /<button[^>]*>Alpha two<\/button>/)
    assert.doesNotMatch(html, /<button[^>]*>Beta one<\/button>/)
    assert.doesNotMatch(html, /<button[^>]*>Beta two<\/button>/)
    assert.equal(html.match(/section-sidebar-sublist/g)?.length, 1)
  })

  it('shows only the first section on screen and hides the rest', () => {
    const html = renderToStaticMarkup(React.createElement(SectionLayout, { categories: categories() }))
    assert.match(html, /<div class="section-panel">CONTENT-A1<\/div>/)
    assert.match(html, /<div class="section-panel" hidden="">CONTENT-A2<\/div>/)
    assert.match(html, /<div class="section-panel" hidden="">CONTENT-B1<\/div>/)
    assert.match(html, /<div class="section-panel" hidden="">CONTENT-S1<\/div>/)
  })

  it('does not list sub-sections for a category with only one section', () => {
    const solo = [categories()[2]]
    const html = renderToStaticMarkup(React.createElement(SectionLayout, { categories: solo }))
    assert.match(html, /<button[^>]*>Solo<\/button>/)
    assert.equal(html.includes('section-sidebar-sublist'), false)
    assert.match(html, /<div class="section-panel">CONTENT-S1<\/div>/)
  })
})
