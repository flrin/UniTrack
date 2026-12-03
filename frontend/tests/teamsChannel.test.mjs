import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let apiClient
let studentService
let teacherService
let teamsUtils
let TeamsChannelBadge
let TeacherTeamsPanel
let ScheduleList
let storage
let originalFetch

const TEAMS_CHANNEL = {
  id: 'team-1',
  subject: 'Interactiunea om-calculator',
  class_type: null,
  required_group: null,
  team_code: 'x7k9p2q',
  channel_url: 'https://teams.microsoft.com/l/channel/abc',
  note: 'Use @stud.ubbcluj.ro account',
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Teams channel: parsing, scope logic, services, and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    apiClient = await server.ssrLoadModule('/src/services/apiClient.ts')
    studentService = await server.ssrLoadModule('/src/services/studentService.ts')
    teacherService = await server.ssrLoadModule('/src/services/teacherService.ts')
    teamsUtils = await server.ssrLoadModule('/src/utils/teamsChannel.ts')
    TeamsChannelBadge = (await server.ssrLoadModule('/src/components/TeamsChannelBadge.tsx')).default
    TeacherTeamsPanel = (await server.ssrLoadModule('/src/components/TeacherTeamsPanel.tsx')).default
    ScheduleList = (await server.ssrLoadModule('/src/components/ScheduleList.tsx')).default
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('parseTeamsSummary and validation', () => {
    it('keeps valid fields and turns blank strings into null', () => {
      const parsed = teamsUtils.parseTeamsSummary({ ...TEAMS_CHANNEL, note: '   ', class_type: '' })
      assert.equal(parsed.id, 'team-1')
      assert.equal(parsed.team_code, 'x7k9p2q')
      assert.equal(parsed.note, null)
      assert.equal(parsed.class_type, null)
    })

    it('returns null for malformed input', () => {
      assert.equal(teamsUtils.parseTeamsSummary(null), null)
      assert.equal(teamsUtils.parseTeamsSummary([]), null)
      assert.equal(teamsUtils.parseTeamsSummary({ subject: 'X' }), null)
    })

    it('rejects empty code and URL, and non-http URLs, on the client', () => {
      assert.ok(teamsUtils.validateTeamsInput({ team_code: '  ', channel_url: '' }))
      assert.ok(teamsUtils.validateTeamsInput({ team_code: '', channel_url: 'ftp://example.com' }))
      assert.equal(teamsUtils.validateTeamsInput({ team_code: 'x7k9p2q', channel_url: '' }), null)
    })

    it('builds a payload with trimmed text and null for empty fields', () => {
      const payload = teamsUtils.buildTeamsPayload(
        'Baze de date',
        { class_type: 'Laborator', required_group: null },
        { team_code: ' abc ', channel_url: '', note: '  ' },
      )
      assert.deepEqual(payload, {
        subject: 'Baze de date',
        class_type: 'Laborator',
        required_group: null,
        team_code: 'abc',
        channel_url: null,
        note: null,
      })
    })
  })

  describe('scope options', () => {
    it('offers course, class type, and group for a lab of one subgroup', () => {
      const options = teamsUtils.buildTeamsScopeOptions({
        subject: 'Interactiunea om-calculator',
        class_type: 'Laborator',
        required_group: '933/1',
        group: '933/1',
      })
      assert.deepEqual(
        options.map((option) => option.key),
        ['course', 'class_type', 'group'],
      )
      assert.equal(options[1].label, 'Only Lab (Interactiunea om-calculator)')
      assert.equal(options[2].label, 'Only this group (933/1)')
      assert.deepEqual(options[2].payload, { class_type: null, required_group: '933/1' })
    })

    it('does not offer a group option for lectures that span several groups', () => {
      const options = teamsUtils.buildTeamsScopeOptions({
        subject: 'Baze de date',
        class_type: 'Curs',
        required_group: 'IE2',
        group: 'IE2',
      })
      assert.deepEqual(
        options.map((option) => option.key),
        ['course', 'class_type'],
      )
    })

    it('finds the stored channel that exactly matches a scope', () => {
      const channels = [
        { ...TEAMS_CHANNEL, id: 'course', class_type: null, required_group: null },
        { ...TEAMS_CHANNEL, id: 'lab', class_type: 'Laborator', required_group: null },
      ]
      assert.equal(
        teamsUtils.findChannelForScope(channels, { class_type: 'Laborator', required_group: null })?.id,
        'lab',
      )
      assert.equal(
        teamsUtils.findChannelForScope(channels, { class_type: null, required_group: '933/2' }),
        undefined,
      )
    })
  })

  describe('services', () => {
    it('keeps teams on student schedule items and leaves them null when absent', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'student-token-1')
      globalThis.fetch = async () =>
        jsonResponse([
          {
            class_id: 'cls-1',
            subject: 'Interactiunea om-calculator',
            time: '10:00 AM - 12:00 PM',
            building_name: 'Univ Cantemir',
            room: 'DC508',
            class_type: 'Laborator',
            target_lat: 46.7729,
            target_lng: 23.6213,
            start_time: '2026-11-10T08:00:00Z',
            end_time: '2026-11-10T10:00:00Z',
            status: 'Pending',
            teams: TEAMS_CHANNEL,
          },
          {
            class_id: 'cls-2',
            subject: 'Baze de date',
            time: '12:00 PM - 2:00 PM',
            building_name: 'FSEGA',
            room: null,
            class_type: 'Curs',
            target_lat: 46.7732,
            target_lng: 23.6236,
            start_time: '2026-11-10T10:00:00Z',
            end_time: '2026-11-10T12:00:00Z',
            status: 'Pending',
          },
        ])

      const schedule = await studentService.getStudentSchedule()
      assert.equal(schedule[0].teams.team_code, 'x7k9p2q')
      assert.equal(schedule[0].teams.channel_url, TEAMS_CHANNEL.channel_url)
      assert.equal(schedule[1].teams, null)
    })

    it('keeps teams on teacher class items', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
      globalThis.fetch = async () =>
        jsonResponse([
          {
            class_id: 'cls-101',
            id: 'cls-101',
            subject: 'Interactiunea om-calculator',
            group: '933/1',
            required_group: '933/1',
            time: '10:00 AM - 12:00 PM',
            building_name: 'Univ Cantemir',
            room: 'DC508',
            class_type: 'Laborator',
            is_optional: false,
            start_time: '2026-11-10T08:00:00Z',
            end_time: '2026-11-10T10:00:00Z',
            teams: TEAMS_CHANNEL,
          },
        ])

      const classes = await teacherService.getTeacherClasses()
      assert.equal(classes[0].teams.id, 'team-1')
    })

    it('sends subject-scoped listing requests with the teacher token', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
      const requests = []
      globalThis.fetch = async (url, init) => {
        requests.push({ url, init })
        return jsonResponse([TEAMS_CHANNEL, { id: 'broken' }])
      }

      const channels = await teacherService.getTeacherTeams('Interactiunea om-calculator')
      assert.equal(requests[0].url, '/api/teacher/teams?subject=Interactiunea+om-calculator')
      assert.equal(requests[0].init.headers.Authorization, 'Bearer teacher-token-1')
      assert.equal(channels.length, 1)
      assert.equal(channels[0].id, 'team-1')
    })

    it('upserts a channel with PUT and returns the saved record', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
      const requests = []
      globalThis.fetch = async (url, init) => {
        requests.push({ url, init })
        return jsonResponse(TEAMS_CHANNEL)
      }

      const saved = await teacherService.upsertTeacherTeams({
        subject: 'Interactiunea om-calculator',
        class_type: null,
        required_group: null,
        team_code: 'x7k9p2q',
        channel_url: null,
        note: null,
      })
      assert.equal(requests[0].url, '/api/teacher/teams')
      assert.equal(requests[0].init.method, 'PUT')
      assert.equal(requests[0].init.headers.Authorization, 'Bearer teacher-token-1')
      assert.equal(JSON.parse(requests[0].init.body).team_code, 'x7k9p2q')
      assert.equal(saved.id, 'team-1')
    })

    it('surfaces the server detail when the upsert is rejected', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
      globalThis.fetch = async () =>
        jsonResponse({ detail: 'You do not teach this subject' }, 403)

      await assert.rejects(
        () => teacherService.upsertTeacherTeams({ subject: 'Baze de date', team_code: 'x' }),
        (err) => err.message.includes('403') && err.message.includes('You do not teach this subject'),
      )
    })

    it('deletes a channel by id', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'teacher-token-1')
      const requests = []
      globalThis.fetch = async (url, init) => {
        requests.push({ url, init })
        return jsonResponse({ message: 'Teams channel removed' })
      }

      await teacherService.deleteTeacherTeams('team-1')
      assert.equal(requests[0].url, '/api/teacher/teams/team-1')
      assert.equal(requests[0].init.method, 'DELETE')
    })
  })

  describe('components', () => {
    it('renders the code, copy button, channel link, and note', () => {
      const html = renderToStaticMarkup(React.createElement(TeamsChannelBadge, { teams: TEAMS_CHANNEL }))
      assert.ok(html.includes('x7k9p2q'))
      assert.ok(html.includes('Copy Code'))
      assert.ok(html.includes('Open Channel'))
      assert.ok(html.includes('https://teams.microsoft.com/l/channel/abc'))
      assert.ok(html.includes('Use @stud.ubbcluj.ro account'))
    })

    it('renders nothing when the channel has neither a code nor a link', () => {
      const html = renderToStaticMarkup(
        React.createElement(TeamsChannelBadge, {
          teams: { ...TEAMS_CHANNEL, team_code: null, channel_url: null },
        }),
      )
      assert.equal(html, '')
    })

    it('shows the Teams badge on a class that has a resolved channel, and omits it otherwise', () => {
      const today = new Date()
      const start = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 10, 0)
      const end = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 12, 0)
      const base = {
        subject: 'Interactiunea om-calculator',
        time: '10:00 AM - 12:00 PM',
        building_name: 'Univ Cantemir',
        room: 'DC508',
        class_type: 'Laborator',
        target_lat: 46.7729,
        target_lng: 23.6213,
        start_time: start.toISOString(),
        end_time: end.toISOString(),
        status: 'Pending',
      }
      const withTeams = renderToStaticMarkup(
        React.createElement(ScheduleList, {
          items: [{ ...base, class_id: 'cls-1', teams: TEAMS_CHANNEL }],
        }),
      )
      assert.ok(withTeams.includes('x7k9p2q'))

      const withoutTeams = renderToStaticMarkup(
        React.createElement(ScheduleList, {
          items: [{ ...base, class_id: 'cls-2', teams: null }],
        }),
      )
      assert.ok(!withoutTeams.includes('MS Teams'))
    })

    it('renders the teacher scope choices and the form before data loads', () => {
      const html = renderToStaticMarkup(
        React.createElement(TeacherTeamsPanel, {
          selected: {
            id: 'cls-101',
            class_id: 'cls-101',
            subject: 'Interactiunea om-calculator',
            group: '933/1',
            required_group: '933/1',
            time: '10:00 AM - 12:00 PM',
            class_type: 'Laborator',
          },
          onChanged: () => {},
        }),
      )
      assert.ok(html.includes('MS Teams code'))
      assert.ok(html.includes('All classes of Interactiunea om-calculator'))
      assert.ok(html.includes('Only this group (933/1)'))
      assert.ok(html.includes('Loading Teams settings...'))
    })
  })
})
