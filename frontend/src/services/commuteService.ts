import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { CommuteLeg, CommuteMode, CommuteSource } from '../types/commute'

export interface CommuteQuery {
  /** Campus date, YYYY-MM-DD. Defaults to today on the server. */
  date?: string
  bufferMinutes?: number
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

export function buildCommutesPath(query: CommuteQuery = {}): string {
  const params = new URLSearchParams()
  if (query.date) params.set('date', query.date)
  if (query.bufferMinutes !== undefined) params.set('buffer_minutes', String(query.bufferMinutes))
  const qs = params.toString()
  return qs ? `/api/student/commutes?${qs}` : '/api/student/commutes'
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null
}

function asNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Parses one leg; returns null when a required field is missing or malformed. */
export function parseCommuteLeg(raw: unknown): CommuteLeg | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Record<string, unknown>
  const mode = r.recommended_mode
  const source = r.source
  const fromClassId = asString(r.from_class_id)
  const toClassId = asString(r.to_class_id)
  const fromBuilding = asString(r.from_building)
  const toBuilding = asString(r.to_building)
  const toSubject = asString(r.to_subject)
  const toStart = asString(r.to_start_time)
  const leaveBy = asString(r.leave_by_time)
  const toLat = asNumber(r.to_lat)
  const toLng = asNumber(r.to_lng)
  const gap = asNumber(r.gap_minutes)
  const recommended = asNumber(r.recommended_minutes)
  if (
    !fromClassId || !toClassId || !fromBuilding || !toBuilding || !toSubject ||
    !toStart || !leaveBy || toLat === null || toLng === null || gap === null || recommended === null ||
    (mode !== 'walk' && mode !== 'bus') ||
    (source !== 'heuristic' && source !== 'google_distance_matrix')
  ) {
    return null
  }
  return {
    from_class_id: fromClassId,
    from_subject: asString(r.from_subject) ?? '',
    from_building: fromBuilding,
    from_room: asString(r.from_room),
    from_end_time: asString(r.from_end_time) ?? '',
    to_class_id: toClassId,
    to_subject: toSubject,
    to_building: toBuilding,
    to_room: asString(r.to_room),
    to_start_time: toStart,
    to_lat: toLat,
    to_lng: toLng,
    gap_minutes: gap,
    distance_meters: asNumber(r.distance_meters) ?? 0,
    walking_minutes: asNumber(r.walking_minutes) ?? 0,
    bus_minutes: asNumber(r.bus_minutes) ?? 0,
    recommended_mode: mode as CommuteMode,
    recommended_minutes: recommended,
    buffer_minutes: asNumber(r.buffer_minutes) ?? 0,
    leave_by_time: leaveBy,
    tight_connection: r.tight_connection === true,
    source: source as CommuteSource,
  }
}

export async function getStudentCommutes(
  query: CommuteQuery = {},
  options: RequestOptions = {},
): Promise<CommuteLeg[]> {
  const response = await fetch(buildApiUrl(buildCommutesPath(query)), {
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Could not load commutes'))
  }
  const rawList = (await response.json()) as unknown
  if (!Array.isArray(rawList)) {
    throw new Error('Malformed commutes response: expected an array')
  }
  return rawList
    .map((item) => parseCommuteLeg(item))
    .filter((leg): leg is CommuteLeg => leg !== null)
}
