import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let apiClient
let roomService
let roomUtils
let freeClassroomModule
let storage
let originalFetch

const FREE_ROOM = {
  room_code: 'C310',
  building_name: 'Cladirea FSEGA',
  building_group: 'FSEGA',
  target_lat: 46.7732,
  target_lng: 23.6236,
  status: 'free_now',
  status_label: 'Free until 14:00 (95 min)',
  free_until_time: '14:00',
  free_for_minutes: 95,
  free_in_minutes: null,
  distance_meters: 120.4,
  next_class_subject: 'Baze de date',
}

const SOON_ROOM = {
  room_code: 'DC504',
  building_name: 'Univ Dimitrie Cantemir, etaj 5',
  building_group: 'Dimitrie Cantemir',
  target_lat: 46.7729,
  target_lng: 23.6213,
  status: 'free_soon',
  status_label: 'Free at 10:10 (in 10 min)',
  free_until_time: null,
  free_for_minutes: null,
  free_in_minutes: 10,
  distance_meters: null,
  next_class_subject: null,
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

describe('Free classroom finder: parsing, requests, and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    apiClient = await server.ssrLoadModule('/src/services/apiClient.ts')
    roomService = await server.ssrLoadModule('/src/services/roomService.ts')
    roomUtils = await server.ssrLoadModule('/src/utils/rooms.ts')
    freeClassroomModule = await server.ssrLoadModule('/src/components/FreeClassroomFinder.tsx')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('parsing and request shape', () => {
    it('parses a valid room and rejects malformed ones', () => {
      const parsed = roomService.parseFreeRoomItem(FREE_ROOM)
      assert.equal(parsed.room_code, 'C310')
      assert.equal(parsed.free_until_time, '14:00')
      assert.equal(parsed.distance_meters, 120.4)

      assert.equal(roomService.parseFreeRoomItem({ ...FREE_ROOM, status: 'occupied' }), null)
      assert.equal(roomService.parseFreeRoomItem({ ...FREE_ROOM, target_lat: '46.7' }), null)
      assert.equal(roomService.parseFreeRoomItem(null), null)
    })

    it('builds the query string from the options that are set', () => {
      assert.equal(roomService.buildFreeRoomsPath(), '/api/rooms/free')
      assert.equal(
        roomService.buildFreeRoomsPath({
          includeSoon: true,
          lat: 46.7729,
          lng: 23.6213,
          sortBy: 'distance',
        }),
        '/api/rooms/free?include_soon=true&lat=46.7729&lng=23.6213&sort_by=distance',
      )
      assert.equal(roomService.buildFreeRoomsPath({ includeSoon: false }), '/api/rooms/free')
    })

    it('sends the bearer token and drops malformed rows', async () => {
      storage.setItem(apiClient.AUTH_TOKEN_STORAGE_KEY, 'student-token-1')
      const requests = []
      globalThis.fetch = async (url, init) => {
        requests.push({ url, init })
        return jsonResponse([FREE_ROOM, { room_code: 'broken' }])
      }

      const rooms = await roomService.getFreeRooms({ sortBy: 'duration' })
      assert.equal(requests[0].url, '/api/rooms/free?sort_by=duration')
      assert.equal(requests[0].init.headers.Authorization, 'Bearer student-token-1')
      assert.deepEqual(
        rooms.map((room) => room.room_code),
        ['C310'],
      )
    })

    it('surfaces the server detail when the request fails', async () => {
      globalThis.fetch = async () => jsonResponse({ detail: "'at' must be an ISO 8601 timestamp" }, 400)

      await assert.rejects(
        () => roomService.getFreeRooms({}, { token: 'student-token-1' }),
        (err) =>
          err.message.includes('Could not load free classrooms') &&
          err.message.includes('400') &&
          err.message.includes('ISO 8601'),
      )
    })

    it('loads the full classroom list for pickers', async () => {
      globalThis.fetch = async (url) => {
        assert.equal(url, '/api/rooms/all')
        return jsonResponse([
          { room_code: 'DC508', building_name: 'Univ Cantemir', building_group: 'Dimitrie Cantemir', target_lat: 46.7729, target_lng: 23.6213 },
          { room_code: 'x' },
        ])
      }
      const rooms = await roomService.getAllClassrooms({ token: 'student-token-1' })
      assert.equal(rooms.length, 1)
      assert.equal(rooms[0].room_code, 'DC508')
    })
  })

  describe('display helpers', () => {
    it('formats distances in metres below one kilometre and in kilometres above', () => {
      assert.equal(roomUtils.formatDistance(120.4), '120 m away')
      assert.equal(roomUtils.formatDistance(1300), '1.3 km away')
      assert.equal(roomUtils.formatDistance(null), null)
    })

    it('lists building pills in canonical order with unknown groups last', () => {
      const rooms = [
        { ...FREE_ROOM, building_group: 'Litere' },
        { ...FREE_ROOM, building_group: 'FSEGA' },
        { ...FREE_ROOM, building_group: 'Other' },
        { ...FREE_ROOM, building_group: 'Weird' },
      ]
      assert.deepEqual(roomUtils.buildBuildingPills(rooms), ['FSEGA', 'Litere', 'Other', 'Weird'])
    })

    it('filters by building and keeps everything for All', () => {
      const rooms = [FREE_ROOM, SOON_ROOM]
      assert.deepEqual(roomUtils.filterByBuilding(rooms, 'All').length, 2)
      assert.deepEqual(
        roomUtils.filterByBuilding(rooms, 'FSEGA').map((room) => room.room_code),
        ['C310'],
      )
    })

    it('writes the next-class note with or without a time', () => {
      assert.equal(roomUtils.formatNextClassNote(FREE_ROOM), 'Next: Baze de date at 14:00')
      assert.equal(
        roomUtils.formatNextClassNote({ ...FREE_ROOM, free_until_time: null }),
        'Next: Baze de date',
      )
      assert.equal(roomUtils.formatNextClassNote(SOON_ROOM), null)
    })
  })

  describe('UI', () => {
    it('renders building pills, the free-now badge, and the distance', () => {
      const html = renderToStaticMarkup(
        React.createElement(freeClassroomModule.FreeRoomsView, {
          rooms: [FREE_ROOM, SOON_ROOM],
          selectedBuilding: 'All',
          includeSoon: false,
          sortBy: 'duration',
          onSelectBuilding: () => {},
          onToggleSoon: () => {},
          onSortBy: () => {},
        }),
      )
      assert.ok(html.includes('>All<'))
      assert.ok(html.includes('>FSEGA<'))
      assert.ok(html.includes('>Dimitrie Cantemir<'))
      assert.ok(html.includes('free-room-badge--free'))
      assert.ok(html.includes('Free until 14:00 (95 min)'))
      assert.ok(html.includes('120 m away · FSEGA'))
      assert.ok(html.includes('Next: Baze de date at 14:00'))
      assert.ok(html.includes('Show freeing within 15 min'))
    })

    it('renders the amber badge for rooms freeing soon', () => {
      const html = renderToStaticMarkup(
        React.createElement(freeClassroomModule.FreeRoomsView, {
          rooms: [SOON_ROOM],
          selectedBuilding: 'All',
          includeSoon: true,
          sortBy: 'duration',
          onSelectBuilding: () => {},
          onToggleSoon: () => {},
          onSortBy: () => {},
        }),
      )
      assert.ok(html.includes('free-room-badge--soon'))
      assert.ok(html.includes('Free at 10:10 (in 10 min)'))
      assert.ok(!html.includes('free-room-badge--free'))
    })

    it('shows the empty state when the selected building has no free rooms', () => {
      const html = renderToStaticMarkup(
        React.createElement(freeClassroomModule.FreeRoomsView, {
          rooms: [FREE_ROOM],
          selectedBuilding: 'Ploiesti',
          includeSoon: false,
          sortBy: 'duration',
          onSelectBuilding: () => {},
          onToggleSoon: () => {},
          onSortBy: () => {},
        }),
      )
      assert.ok(html.includes('No free rooms right now.'))
    })

    it('shows a geolocation notice when one is passed in', () => {
      const html = renderToStaticMarkup(
        React.createElement(freeClassroomModule.FreeRoomsView, {
          rooms: [FREE_ROOM],
          selectedBuilding: 'All',
          includeSoon: false,
          sortBy: 'duration',
          notice: 'Location access was denied.',
          onSelectBuilding: () => {},
          onToggleSoon: () => {},
          onSortBy: () => {},
        }),
      )
      assert.ok(html.includes('Location access was denied.'))
    })

    it('shows the loading state before the first response', () => {
      const html = renderToStaticMarkup(React.createElement(freeClassroomModule.default))
      assert.ok(html.includes('Loading free classrooms'))
      assert.ok(html.includes('Free classrooms'))
    })
  })
})
