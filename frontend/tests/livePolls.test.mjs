import assert from 'node:assert/strict'
import { after, before, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer } from './helpers/testServer.mjs'

let server
let rules
let service

const POLL_RAW = {
  id: 'p-1',
  class_session_id: 's-lab',
  subject: 'Baze de date',
  class_type: 'Laborator',
  mode: 'quiz',
  selection_mode: 'multi_choice',
  question: 'Which are keys?',
  is_anonymous: false,
  partial_credit: true,
  max_points: 2,
  status: 'open',
  duration_seconds: 120,
  opened_at: '2026-12-03T09:00:00Z',
  expires_at: '2026-12-03T09:02:00Z',
  closed_at: null,
  total_responses: 3,
  results_visible: false,
  options: [
    { id: 'o-2', text: 'B', order_index: 1, count: 0, percentage: 0, is_correct: null },
    { id: 'o-1', text: 'A', order_index: 0, count: 0, percentage: 0, is_correct: null },
  ],
  my_response: {
    selected_option_ids: ['o-1'],
    points_earned: null,
    is_correct: null,
    submitted_at: '2026-12-03T09:00:30Z',
  },
}

const BASE_QUIZ = {
  classId: 's-lab',
  classType: 'Laborator',
  mode: 'quiz',
  selectionMode: 'single_choice',
  question: 'Q',
  options: [
    { text: 'A', isCorrect: true },
    { text: 'B', isCorrect: false },
  ],
  isAnonymous: true,
  partialCredit: false,
  maxPoints: 1,
  durationSeconds: 120,
}

describe('Live polls and pop quizzes', () => {
  before(async () => {
    server = await createTestViteServer()
    rules = await server.ssrLoadModule('/src/utils/polls.ts')
    service = await server.ssrLoadModule('/src/services/pollService.ts')
  })

  after(async () => {
    await server.close()
  })

  describe('rules', () => {
    it('opens lectures as polls and everything else as graded quizzes', () => {
      assert.equal(rules.defaultPollMode('Curs'), 'poll')
      assert.equal(rules.defaultPollMode('course'), 'poll')
      assert.equal(rules.defaultPollMode('Laborator'), 'quiz')
      assert.equal(rules.defaultPollMode('Seminar'), 'quiz')
      assert.equal(rules.defaultPollMode(null), 'quiz')
      assert.equal(rules.defaultPollMode(undefined), 'quiz')
    })

    it('accepts a valid quiz and explains each rejected draft', () => {
      assert.equal(rules.validatePollDraft(BASE_QUIZ), null)
      assert.match(rules.validatePollDraft({ ...BASE_QUIZ, question: '   ' }), /question/i)
      assert.match(rules.validatePollDraft({ ...BASE_QUIZ, question: 'x'.repeat(301) }), /300/)
      assert.match(
        rules.validatePollDraft({ ...BASE_QUIZ, options: [{ text: 'A', isCorrect: true }, { text: ' ', isCorrect: false }] }),
        /at least 2/,
      )
      assert.match(
        rules.validatePollDraft({
          ...BASE_QUIZ,
          options: [{ text: 'A', isCorrect: false }, { text: 'B', isCorrect: false }],
        }),
        /correct/i,
      )
      assert.match(
        rules.validatePollDraft({
          ...BASE_QUIZ,
          options: [{ text: 'A', isCorrect: true }, { text: 'B', isCorrect: true }],
        }),
        /exactly one correct/,
      )
      assert.match(rules.validatePollDraft({ ...BASE_QUIZ, maxPoints: 0 }), /more than 0 points/)
    })

    it('does not ask for correct answers on a poll', () => {
      const poll = {
        ...BASE_QUIZ,
        mode: 'poll',
        maxPoints: 0,
        options: [
          { text: 'A', isCorrect: false },
          { text: 'B', isCorrect: false },
        ],
      }
      assert.equal(rules.validatePollDraft(poll), null)
    })

    it('builds the poll body with snake_case keys, drops blank options and forces anonymity off for quizzes', () => {
      const poll = rules.buildPollBody({
        ...BASE_QUIZ,
        mode: 'poll',
        maxPoints: 1,
        isAnonymous: true,
        options: [
          { text: ' A ', isCorrect: true },
          { text: '', isCorrect: false },
          { text: 'B', isCorrect: false },
        ],
      })
      assert.deepEqual(poll, {
        class_id: 's-lab',
        mode: 'poll',
        selection_mode: 'single_choice',
        question: 'Q',
        options: [
          { text: 'A', is_correct: false },
          { text: 'B', is_correct: false },
        ],
        is_anonymous: true,
        partial_credit: false,
        max_points: 0,
        duration_seconds: 120,
      })

      const quiz = rules.buildPollBody({ ...BASE_QUIZ, isAnonymous: true })
      assert.equal(quiz.is_anonymous, false)
      assert.equal(quiz.max_points, 1)
      assert.deepEqual(quiz.options, [
        { text: 'A', is_correct: true },
        { text: 'B', is_correct: false },
      ])
    })

    it('omits the duration for a manual close and only keeps partial credit for multi-choice quizzes', () => {
      const manual = rules.buildPollBody({ ...BASE_QUIZ, durationSeconds: null })
      assert.equal('duration_seconds' in manual, false)

      const singleWithPartial = rules.buildPollBody({ ...BASE_QUIZ, partialCredit: true })
      assert.equal(singleWithPartial.partial_credit, false)

      const multiWithPartial = rules.buildPollBody({ ...BASE_QUIZ, selectionMode: 'multi_choice', partialCredit: true })
      assert.equal(multiWithPartial.partial_credit, true)
    })

    it('counts down in whole seconds and formats the timer', () => {
      const expires = '2026-12-03T09:02:00Z'
      assert.equal(rules.secondsLeft(expires, Date.parse('2026-12-03T09:01:30Z')), 30)
      assert.equal(rules.secondsLeft(expires, Date.parse('2026-12-03T09:05:00Z')), 0)
      assert.equal(rules.secondsLeft(null, Date.now()), null)
      assert.equal(rules.formatCountdown(125), '2:05')
      assert.equal(rules.formatCountdown(0), '0:00')
      assert.equal(rules.formatCountdown(null), 'Open until closed')
    })

    it('clamps histogram bars and labels answers', () => {
      assert.equal(rules.barWidth({ percentage: 42.5 }), '42.5%')
      assert.equal(rules.barWidth({ percentage: 150 }), '100%')
      assert.equal(rules.barWidth({ percentage: -3 }), '0%')
      assert.equal(rules.answerLabel(true), 'Correct')
      assert.equal(rules.answerLabel(false), 'Not quite')
      assert.equal(rules.answerLabel(null), '')
      assert.equal(rules.selectionHint('multi_choice'), 'Choose one or more')
      assert.equal(rules.selectionHint('single_choice'), 'Choose one')
    })

    it('words the toast for a poll.opened event by mode', () => {
      assert.deepEqual(rules.pollOpenedToast({ mode: 'quiz', question: 'Q1' }), {
        title: 'Pop quiz is open',
        body: 'Q1',
      })
      assert.deepEqual(rules.pollOpenedToast({ mode: 'poll', question: 'Q2' }), {
        title: 'Poll is open',
        body: 'Q2',
      })
    })
  })

  describe('service parsing', () => {
    it('maps a poll to camelCase, sorts the options and keeps the student view intact', () => {
      const poll = service.parsePoll(POLL_RAW)
      assert.equal(poll.id, 'p-1')
      assert.equal(poll.mode, 'quiz')
      assert.equal(poll.selectionMode, 'multi_choice')
      assert.equal(poll.durationSeconds, 120)
      assert.equal(poll.expiresAt, '2026-12-03T09:02:00Z')
      assert.deepEqual(poll.options.map((option) => option.id), ['o-1', 'o-2'])
      assert.deepEqual(poll.myResponse.selectedOptionIds, ['o-1'])
      assert.equal(poll.myResponse.pointsEarned, null)
    })

    it('falls back to safe defaults and rejects malformed polls', () => {
      assert.equal(service.parsePoll(null), null)
      assert.equal(service.parsePoll({ mode: 'quiz' }), null)
      const poll = service.parsePoll({ id: 'x', mode: 'bogus', selection_mode: 'bogus', status: 'closed' })
      assert.equal(poll.mode, 'poll')
      assert.equal(poll.selectionMode, 'single_choice')
      assert.equal(poll.status, 'closed')
      assert.deepEqual(poll.options, [])
      assert.equal(poll.myResponse, null)
    })

    it('reads the poll.opened event the dashboard uses for its toast', () => {
      const event = service.parsePollOpenedEvent({
        poll_id: 'p-1',
        class_session_id: 's-lab',
        subject: 'Baze de date',
        mode: 'quiz',
        question: 'Which are keys?',
        expires_at: null,
      })
      assert.equal(event.pollId, 'p-1')
      assert.equal(event.mode, 'quiz')
      assert.equal(event.expiresAt, null)
      assert.equal(service.parsePollOpenedEvent({}), null)
    })
  })

  describe('panels', () => {
    it('renders the student panel with the empty state before any poll loads', async () => {
      const StudentPollPanel = (await server.ssrLoadModule('/src/components/StudentPollPanel.tsx')).default
      const markup = renderToStaticMarkup(React.createElement(StudentPollPanel, { classId: 's-lab' }))
      assert.match(markup, /No live poll or quiz right now/)
      assert.doesNotMatch(markup, /Submit answer/)
    })

    it('renders the teacher panel with the open button and no live card', async () => {
      const TeacherPollPanel = (await server.ssrLoadModule('/src/components/TeacherPollPanel.tsx')).default
      const markup = renderToStaticMarkup(
        React.createElement(TeacherPollPanel, { classId: 's-lab', classType: 'Laborator' }),
      )
      assert.match(markup, /Live poll or quiz/)
      assert.match(markup, /New poll or quiz/)
      assert.doesNotMatch(markup, /Open to students/)
    })
  })
})
