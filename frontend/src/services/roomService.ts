import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { ClassroomItem, FreeRoomItem, FreeRoomsSortBy, RoomAvailabilityStatus } from '../types/rooms'

export interface FreeRoomsQuery {
  includeSoon?: boolean
  /** Sends the user's position; needed for `sortBy: 'distance'`. */
  lat?: number
  lng?: number
  sortBy?: FreeRoomsSortBy
}

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`
  }
  return headers
}

function asNumberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

function asStringOrNull(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

export function buildFreeRoomsPath(query: FreeRoomsQuery = {}): string {
  const params = new URLSearchParams()
  if (query.includeSoon) params.set('include_soon', 'true')
  if (query.lat !== undefined && query.lng !== undefined) {
    params.set('lat', String(query.lat))
    params.set('lng', String(query.lng))
  }
  if (query.sortBy) params.set('sort_by', query.sortBy)
  const qs = params.toString()
  return qs ? `/api/rooms/free?${qs}` : '/api/rooms/free'
}

/** Parses one room from any response. Returns null when the required fields are missing. */
export function parseFreeRoomItem(raw: unknown): FreeRoomItem | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const status = record.status
  if (
    typeof record.room_code !== 'string' ||
    typeof record.building_group !== 'string' ||
    typeof record.status_label !== 'string' ||
    (status !== 'free_now' && status !== 'free_soon') ||
    typeof record.target_lat !== 'number' ||
    typeof record.target_lng !== 'number'
  ) {
    return null
  }
  return {
    room_code: record.room_code,
    building_name: asStringOrNull(record.building_name) ?? record.room_code,
    building_group: record.building_group,
    target_lat: record.target_lat,
    target_lng: record.target_lng,
    status: status as RoomAvailabilityStatus,
    status_label: record.status_label,
    free_until_time: asStringOrNull(record.free_until_time),
    free_for_minutes: asNumberOrNull(record.free_for_minutes),
    free_in_minutes: asNumberOrNull(record.free_in_minutes),
    distance_meters: asNumberOrNull(record.distance_meters),
    next_class_subject: asStringOrNull(record.next_class_subject),
  }
}

export async function getFreeRooms(
  query: FreeRoomsQuery = {},
  options: RequestOptions = {},
): Promise<FreeRoomItem[]> {
  const response = await fetch(buildApiUrl(buildFreeRoomsPath(query)), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load free classrooms'))
  }
  const rawList = (await response.json()) as unknown
  if (!Array.isArray(rawList)) {
    throw new Error('Malformed free classrooms response: expected an array')
  }
  return rawList
    .map((item) => parseFreeRoomItem(item))
    .filter((item): item is FreeRoomItem => item !== null)
}

export function parseClassroomItem(raw: unknown): ClassroomItem | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  if (
    typeof record.room_code !== 'string' ||
    typeof record.building_group !== 'string' ||
    typeof record.target_lat !== 'number' ||
    typeof record.target_lng !== 'number'
  ) {
    return null
  }
  return {
    room_code: record.room_code,
    building_name: asStringOrNull(record.building_name) ?? record.room_code,
    building_group: record.building_group,
    target_lat: record.target_lat,
    target_lng: record.target_lng,
  }
}

export async function getAllClassrooms(options: RequestOptions = {}): Promise<ClassroomItem[]> {
  const response = await fetch(buildApiUrl('/api/rooms/all'), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load classrooms'))
  }
  const rawList = (await response.json()) as unknown
  if (!Array.isArray(rawList)) {
    throw new Error('Malformed classrooms response: expected an array')
  }
  return rawList
    .map((item) => parseClassroomItem(item))
    .filter((item): item is ClassroomItem => item !== null)
}
