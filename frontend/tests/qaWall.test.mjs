import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let rules
let service
let originalFetch

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

// What the server sends. There is no author field anywhere in it.
const QUESTION_RAW = {
  id: 'qa-1',
  class_session_id: 's-curs',
  subject: 'Baze de date',
  body: 'What is a B-tree?',
  upvote_count: 3,
  is_answered: false,
  teacher_reply: null,
  is_pinned: false,
  is_hidden: false,
  created_at: '2026-12-03T09:00:00Z',
  has_upvoted: true,
}

function question(overrides) {
  return { ...QUESTION_RAW, ...overrides }
}

describe('Anonymous Q&A wall', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/qa.ts')
    service = await server.ssrLoadModule('/src/services/qaService.ts')
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('rules', () => {
    it('validates a question the same way the server does', () => {
      assert.match(rules.validateQuestionBody('   '), /at least 3/)
      assert.match(rules.validateQuestionBody('ab'), /at least 3/)
      assert.equal(rules.validateQuestionBody('  abc  '), null)
      assert.match(rules.validateQuestionBody('x'.repeat(501)), /at most 500/)
      assert.equal(rules.validateQuestionBody('x'.repeat(500)), null)
    })

    it('sorts the wall pinned first, then unanswered, then by upvotes, then newest', () => {
      const pinned = service.parseQAQuestion(question({ id: 'pinned', is_pinned: true, upvote_count: 0 }))
      const quiet = service.parseQAQuestion(question({ id: 'quiet', upvote_count: 1 }))
      const popular = service.parseQAQuestion(question({ id: 'popular', upvote_count: 5 }))
      const answered = service.parseQAQuestion(question({ id: 'answered', is_answered: true, upvote_count: 9 }))
      const newer = service.parseQAQuestion(
        question({ id: 'newer', upvote_count: 5, created_at: '2026-12-03T10:00:00Z' }),
      )
      const order = rules.sortWall([answered, quiet, popular, pinned, newer]).map((item) => item.id)
      assert.deepEqual(order, ['pinned', 'newer', 'popular', 'quiet', 'answered'])
    })

    it('does not mutate the list it sorts', () => {
      const items = [service.parseQAQuestion(question({ id: 'a', upvote_count: 1 })), service.parseQAQuestion(question({ id: 'b', upvote_count: 2 }))]
      rules.sortWall(items)
      assert.deepEqual(items.map((item) => item.id), ['a', 'b'])
    })

    it('labels the badges and the teacher actions', () => {
      assert.deepEqual(rules.questionBadges({ isPinned: true, isAnswered: true, isHidden: false }), ['Pinned', 'Answered'])
      assert.deepEqual(rules.questionBadges({ isPinned: false, isAnswered: false, isHidden: true }), ['Hidden'])
      assert.equal(rules.answeredActionLabel(false), 'Mark answered')
      assert.equal(rules.answeredActionLabel(true), 'Mark unanswered')
      assert.equal(rules.pinActionLabel(false), 'Pin')
      assert.equal(rules.hideActionLabel(false), 'Hide / Remove')
      assert.equal(rules.hideActionLabel(true), 'Show again')
    })

    it('lets only a student who is present post', () => {
      assert.equal(rules.canPostQuestion('student', true), true)
      assert.equal(rules.canPostQuestion('student', undefined), true)
      assert.equal(rules.canPostQuestion('student', false), false)
      assert.equal(rules.canPostQuestion('teacher', true), false)
    })

    it('formats the time and the archive day without throwing on bad input', () => {
      assert.match(rules.formatAskedAt('2026-12-03T09:05:00Z'), /\d{2}:\d{2}/)
      assert.equal(rules.formatAskedAt('not a date'), '')
      assert.notEqual(rules.formatArchiveDay('2026-12-03'), '')
      assert.equal(rules.formatArchiveDay('garbage'), 'garbage')
    })
  })

  describe('service parsing', () => {
    it('maps a question to camelCase and never reads an author field', () => {
      const parsed = service.parseQAQuestion({ ...QUESTION_RAW, user_id: 'student-1', author_name: 'Alice Doe' })
      assert.equal(parsed.id, 'qa-1')
      assert.equal(parsed.upvoteCount, 3)
      assert.equal(parsed.hasUpvoted, true)
      assert.equal(parsed.teacherReply, null)
      assert.equal('userId' in parsed, false)
      assert.equal('user_id' in parsed, false)
      assert.equal('authorName' in parsed, false)
      assert.equal(JSON.stringify(parsed).includes('Alice'), false)
    })

    it('rejects a malformed question and groups the archive by day', () => {
      assert.equal(service.parseQAQuestion({ body: 'no id' }), null)
      const days = service.parseQAArchive([
        { session_date: '2026-12-03', questions: [QUESTION_RAW, { body: 'broken' }] },
        { session_date: '2026-11-02', questions: [] },
        'junk',
      ])
      assert.deepEqual(days.map((day) => day.sessionDate), ['2026-12-03', '2026-11-02'])
      assert.equal(days[0].questions.length, 1)
    })
  })

  describe('requests', () => {
    it('sends the hidden-questions flag only when asked, and never an author id', async () => {
      const calls = []
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), init })
        return jsonResponse([QUESTION_RAW])
      }
      await service.listSessionQA('s-curs', { token: 'teacher-1' })
      await service.listSessionQA('s-curs', { token: 'teacher-1', includeHidden: true })
      assert.equal(calls[0].url.endsWith('/api/sessions/s-curs/qa'), true)
      assert.equal(calls[1].url.endsWith('/api/sessions/s-curs/qa?include_hidden=true'), true)
      assert.equal(calls[0].init.headers.Authorization, 'Bearer teacher-1')
    })

    it('sends a moderation patch with only the keys that changed', async () => {
      let sent = null
      globalThis.fetch = async (_url, init) => {
        sent = JSON.parse(init.body)
        return jsonResponse({ ...QUESTION_RAW, is_answered: true })
      }
      const updated = await service.moderateQuestion('qa-1', { isAnswered: true }, { token: 'teacher-1' })
      assert.deepEqual(sent, { is_answered: true })
      assert.equal(updated.isAnswered, true)

      await service.moderateQuestion('qa-1', { teacherReply: null }, { token: 'teacher-1' })
      assert.deepEqual(sent, { teacher_reply: null })
    })

    it('posts the trimmed text and surfaces the server detail on a refused post', async () => {
      let sent = null
      globalThis.fetch = async (_url, init) => {
        sent = JSON.parse(init.body)
        return jsonResponse({ detail: 'You must be checked in as Present to join this lab' }, 403)
      }
      await assert.rejects(
        () => service.askQuestion('s-curs', '  What is a B-tree?  ', { token: 'student-1' }),
        /checked in as Present/,
      )
      assert.deepEqual(sent, { body: 'What is a B-tree?' })
    })

    it('encodes the subject in the archive URL', async () => {
      let requested = ''
      globalThis.fetch = async (url) => {
        requested = String(url)
        return jsonResponse([])
      }
      await service.getSubjectArchive('Baze de date', { token: 'student-1' })
      assert.equal(requested.endsWith('/api/subjects/Baze%20de%20date/qa-archive'), true)
    })
  })

  describe('panel', () => {
    it('shows the anonymity notice and the empty state to a student who is present', async () => {
      const QAWallPanel = (await server.ssrLoadModule('/src/components/QAWallPanel.tsx')).default
      const markup = renderToStaticMarkup(
        React.createElement(QAWallPanel, { classId: 's-curs', subject: 'Baze de date', role: 'student', isStudentPresent: true }),
      )
      assert.match(markup, /100% Anonymous/)
      assert.match(markup, /Post question/)
      assert.doesNotMatch(markup, /Check in to class to ask or upvote/)
      assert.doesNotMatch(markup, /Show hidden questions/)
    })

    it('turns the composer off with a reason when the student is not checked in', async () => {
      const QAWallPanel = (await server.ssrLoadModule('/src/components/QAWallPanel.tsx')).default
      const markup = renderToStaticMarkup(
        React.createElement(QAWallPanel, { classId: 's-curs', subject: 'Baze de date', role: 'student', isStudentPresent: false }),
      )
      assert.match(markup, /Check in to class to ask or upvote/)
      assert.match(markup, /<textarea[^>]*disabled/)
    })

    it('gives the teacher the hidden toggle and no student composer', async () => {
      const QAWallPanel = (await server.ssrLoadModule('/src/components/QAWallPanel.tsx')).default
      const markup = renderToStaticMarkup(
        React.createElement(QAWallPanel, { classId: 's-curs', subject: 'Baze de date', role: 'teacher' }),
      )
      assert.match(markup, /Show hidden questions/)
      assert.doesNotMatch(markup, /Post question/)
      assert.doesNotMatch(markup, /100% Anonymous/)
    })
  })
})
