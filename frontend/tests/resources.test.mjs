import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let utils
let service
let listModule
let composerModule
let drawerModule
let libraryModule
let originalFetch

const RES_TEACHER = {
  id: 'r1',
  class_session_id: 's-lab',
  subject: 'Baze de date',
  resource_type: 'lab_sheet',
  title: 'Laborator 3',
  description: null,
  author_name: 'Grigoreta Cojocar',
  author_role: 'teacher',
  author_attended_session: false,
  is_teacher_verified: true,
  is_pinned: false,
  external_url: 'https://example.org/lab3',
  file: null,
  session_date: '2026-11-09',
  session_time: '10:00 AM',
  class_type: 'Laborator',
  created_at: '2026-11-08T10:00:00Z',
  can_manage: true,
  can_verify: true,
}

const RES_NOTE = {
  id: 'r2',
  class_session_id: 's-lab',
  subject: 'Baze de date',
  resource_type: 'student_notes',
  title: 'Notite curs',
  description: 'Ce am scris la laborator',
  author_name: 'Alice Doe',
  author_role: 'student',
  author_attended_session: true,
  is_teacher_verified: false,
  is_pinned: false,
  external_url: null,
  file: {
    file_id: 'f1',
    filename: 'notite.pdf',
    content_type: 'application/pdf',
    size_bytes: 2048,
    download_url: '/api/files/f1',
  },
  session_date: '2026-11-10',
  session_time: '10:00 AM',
  class_type: 'Laborator',
  created_at: '2026-11-09T12:00:00Z',
  can_manage: false,
  can_verify: true,
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function listProps(overrides = {}) {
  return {
    items: [RES_TEACHER, RES_NOTE],
    groupByDay: false,
    busyId: null,
    onOpenFile: () => {},
    onVerify: () => {},
    onPin: () => {},
    onDelete: () => {},
    ...overrides,
  }
}

describe('Class resources: utilities, service, and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    utils = await server.ssrLoadModule('/src/utils/resources.ts')
    service = await server.ssrLoadModule('/src/services/resourceService.ts')
    listModule = await server.ssrLoadModule('/src/components/ResourceItemList.tsx')
    composerModule = await server.ssrLoadModule('/src/components/ResourceComposer.tsx')
    drawerModule = await server.ssrLoadModule('/src/components/ClassDetailDrawer.tsx')
    libraryModule = await server.ssrLoadModule('/src/components/ResourceLibraryPanel.tsx')
  })

  beforeEach(() => {
    installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('rules and labels', () => {
    it('labels verification signals: official, teacher-verified, attended, and pinned', () => {
      assert.deepEqual(utils.resourceBadges(RES_TEACHER).map((badge) => badge.label), ['Official material'])
      const verifiedNote = utils.resourceBadges({ ...RES_NOTE, is_teacher_verified: true, is_pinned: true })
      assert.deepEqual(verifiedNote.map((badge) => badge.key), ['verified', 'attended', 'pinned'])
      assert.deepEqual(utils.resourceBadges(RES_NOTE).map((badge) => badge.key), ['attended'])
    })

    it('validates composer input the same way the server does', () => {
      const draft = { title: '  Ghid  ', description: ' pe scurt ', resourceType: 'study_guide', externalUrl: '' }
      const ok = utils.buildResourceInput(draft, 'student', 'file-1')
      assert.deepEqual(ok.input, {
        title: 'Ghid',
        description: 'pe scurt',
        resource_type: 'study_guide',
        stored_file_id: 'file-1',
      })

      assert.equal(utils.buildResourceInput({ ...draft, title: '   ' }, 'student', 'f').ok, false)
      assert.equal(utils.buildResourceInput({ ...draft, resourceType: 'slides' }, 'student', 'f').ok, false)
      assert.equal(utils.buildResourceInput({ ...draft, resourceType: 'slides' }, 'teacher', 'f').ok, true)
      assert.equal(utils.buildResourceInput({ ...draft, externalUrl: 'ftp://x' }, 'student', null).ok, false)
      assert.equal(utils.buildResourceInput({ ...draft }, 'student', null).ok, false, 'needs a file or a link')
      assert.deepEqual(
        utils.buildResourceInput({ ...draft, externalUrl: 'https://example.org/x' }, 'student', null).input,
        { title: 'Ghid', description: 'pe scurt', resource_type: 'study_guide', external_url: 'https://example.org/x' },
      )
    })

    it('checks a file before uploading it', () => {
      assert.match(utils.checkResourceFile({ name: 'tool.exe', size: 10 }), /not allowed/)
      assert.match(utils.checkResourceFile({ name: 'big.pdf', size: 16 * 1024 * 1024 }), /15 MB/)
      assert.match(utils.checkResourceFile({ name: 'empty.pdf', size: 0 }), /empty/)
      assert.equal(utils.checkResourceFile({ name: 'slides.PDF', size: 100 }), null)
    })

    it('builds library query strings from the filter', () => {
      assert.equal(utils.buildLibraryQuery({ resourceType: 'all', verifiedOnly: false, search: '' }), '')
      assert.equal(
        utils.buildLibraryQuery({ resourceType: 'study_guide', verifiedOnly: true, search: ' Ghid ' }),
        '?resource_type=study_guide&verified_only=true&search=Ghid',
      )
    })

    it('groups items by class date and formats dates and sizes', () => {
      const groups = utils.groupByDate([RES_NOTE, RES_TEACHER, { ...RES_TEACHER, id: 'r3', session_date: null }])
      assert.equal(groups.length, 3)
      assert.ok(groups[0].label.includes('2026'))
      assert.equal(groups[2].label, 'Unscheduled')

      assert.equal(utils.formatFileSize(512), '512 B')
      assert.equal(utils.formatFileSize(2048), '2 KB')
      assert.equal(utils.formatFileSize(3 * 1024 * 1024), '3.0 MB')
    })

    it('lists subjects once, sorted', () => {
      assert.deepEqual(
        utils.uniqueSubjects([{ subject: 'Retele' }, { subject: 'Baze de date' }, { subject: 'Retele' }]),
        ['Baze de date', 'Retele'],
      )
    })
  })

  describe('service', () => {
    it('parses resources and rejects malformed ones', () => {
      const parsed = service.parseCourseResource(RES_NOTE)
      assert.equal(parsed.file.filename, 'notite.pdf')
      assert.equal(service.parseCourseResource({ ...RES_NOTE, resource_type: 'video' }), null)
      assert.equal(service.parseCourseResource({ ...RES_NOTE, author_role: 'admin' }), null)
    })

    it('loads the library with filters and an encoded subject', async () => {
      let requested = null
      globalThis.fetch = async (url) => {
        requested = String(url)
        return jsonResponse([RES_NOTE, { id: 'broken' }])
      }
      const items = await service.getSubjectResources(
        'Baze de date',
        { resourceType: 'study_guide', verifiedOnly: false, search: '' },
        { token: 't' },
      )
      assert.equal(items.length, 1)
      assert.equal(requested, '/api/subjects/Baze%20de%20date/resources?resource_type=study_guide')
      globalThis.fetch = originalFetch
    })

    it('creates a resource with a JSON body and the bearer token', async () => {
      let sent = null
      globalThis.fetch = async (url, init) => {
        sent = { url: String(url), method: init.method, body: JSON.parse(init.body), auth: init.headers.Authorization }
        return jsonResponse(RES_NOTE, 201)
      }
      const saved = await service.createClassResource(
        's-lab',
        { title: 'Notite', resource_type: 'student_notes', stored_file_id: 'f1' },
        { token: 'tok-1' },
      )
      assert.equal(saved.id, 'r2')
      assert.equal(sent.method, 'POST')
      assert.equal(sent.url, '/api/sessions/s-lab/resources')
      assert.equal(sent.body.stored_file_id, 'f1')
      assert.equal(sent.auth, 'Bearer tok-1')
      globalThis.fetch = originalFetch
    })

    it('opens files through a short-lived grant rather than a stored token', async () => {
      const opened = []
      globalThis.window.open = (...args) => {
        opened.push(args)
        return null
      }
      const calls = []
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init.method })
        return jsonResponse({ url: '/api/files/f1?dl=grant-abc' })
      }
      await service.openResourceFile(RES_NOTE.file, { token: 't' })
      assert.equal(calls[0].method, 'POST')
      assert.equal(calls[0].url, '/api/files/f1/download-token')
      assert.deepEqual(opened, [['/api/files/f1?dl=grant-abc', '_blank', 'noopener,noreferrer']])
      globalThis.fetch = originalFetch
    })

    it('surfaces the server detail when a deletion is refused', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: 'You cannot delete this resource' }, 403)
      await assert.rejects(service.deleteResource('r2', { token: 't' }), /cannot delete/)
      globalThis.fetch = originalFetch
    })
  })

  describe('rendering', () => {
    it('shows badges and only the actions the item allows', () => {
      const teacherView = renderToStaticMarkup(React.createElement(listModule.default, listProps()))
      assert.ok(teacherView.includes('Official material'))
      assert.ok(teacherView.includes('● Attended session'))
      assert.ok(teacherView.includes('Open link ↗'))
      assert.ok(teacherView.includes('notite.pdf (2 KB)'))
      assert.ok(teacherView.includes('>Verify</button>'), 'teacher can verify a student note')
      assert.ok(teacherView.includes('>Pin</button>'))
      // Only the teacher's own material is deletable here; the student note is not the teacher's to delete.
      assert.equal(teacherView.split('>Delete</button>').length - 1, 1)

      const studentView = renderToStaticMarkup(
        React.createElement(listModule.default, listProps({ onVerify: undefined, onPin: undefined, onDelete: undefined })),
      )
      assert.ok(!studentView.includes('>Verify</button>'))
      assert.ok(!studentView.includes('>Pin</button>'))
    })

    it('groups rows under class-date headings when asked', () => {
      const markup = renderToStaticMarkup(
        React.createElement(listModule.default, listProps({ groupByDay: true })),
      )
      assert.equal(markup.split('resource-group-heading').length - 1, 2)
    })

    it('shows the empty message', () => {
      const markup = renderToStaticMarkup(
        React.createElement(listModule.default, listProps({ items: [], emptyText: 'Nimic inca.' })),
      )
      assert.ok(markup.includes('Nimic inca.'))
    })

    it('composer offers only the types the role may post', () => {
      const student = renderToStaticMarkup(
        React.createElement(composerModule.default, { classId: 's-lab', role: 'student', onCreated: () => {} }),
      )
      assert.ok(student.includes('Student notes'))
      assert.ok(student.includes('Study guide'))
      assert.ok(!student.includes('Lab sheet'))
      assert.ok(!student.includes('>Slides<'))

      const teacher = renderToStaticMarkup(
        React.createElement(composerModule.default, { classId: 's-lab', role: 'teacher', onCreated: () => {} }),
      )
      assert.ok(teacher.includes('Lab sheet'))
      assert.ok(teacher.includes('Add material'))
    })

    it('drawer names the class and shows a loading state before data arrives', () => {
      const markup = renderToStaticMarkup(
        React.createElement(drawerModule.default, {
          classId: 's-lab',
          title: 'Baze de date',
          subtitle: '10:00 AM - 12:00 PM',
          role: 'student',
          onClose: () => {},
        }),
      )
      assert.ok(markup.includes('aria-label="Materials for Baze de date"'))
      assert.ok(markup.includes('Loading materials'))
    })

    it('library asks for classes when no subjects are known, and lists subjects otherwise', () => {
      const empty = renderToStaticMarkup(React.createElement(libraryModule.default, { subjects: [], role: 'student' }))
      assert.ok(empty.includes('Subjects appear here'))

      const filled = renderToStaticMarkup(
        React.createElement(libraryModule.default, { subjects: ['Baze de date', 'Retele'], role: 'teacher' }),
      )
      assert.ok(filled.includes('Resource library'))
      assert.ok(filled.includes('>Retele</option>'))
      assert.ok(filled.includes('Verified only'))
    })
  })
})
