import type { FreeRoomItem } from '../types/rooms'

export const ALL_BUILDINGS = 'All'

/** Filter pill order, matching the backend's `utils.BUILDING_GROUPS`. */
const BUILDING_ORDER = [
  'FSEGA',
  'Dimitrie Cantemir',
  'Mathematica',
  'Cladirea Centrala',
  'Ploiesti',
  'NTT Data',
  'Litere',
  'Other',
] as const

/** "120 m away", "1.3 km away", or null when there is no distance. */
export function formatDistance(meters: number | null): string | null {
  if (meters === null || !Number.isFinite(meters)) return null
  if (meters < 1000) return `${Math.round(meters)} m away`
  return `${(meters / 1000).toFixed(1)} km away`
}

/** Building pills for the rooms present, in canonical order; unknown groups go last. */
export function buildBuildingPills(rooms: readonly FreeRoomItem[]): string[] {
  const present = new Set(rooms.map((room) => room.building_group))
  const known = BUILDING_ORDER.filter((group) => present.has(group))
  const unknown = [...present]
    .filter((group) => !(BUILDING_ORDER as readonly string[]).includes(group))
    .sort((a, b) => a.localeCompare(b))
  return [...known, ...unknown]
}

export function filterByBuilding(
  rooms: readonly FreeRoomItem[],
  building: string,
): FreeRoomItem[] {
  if (building === ALL_BUILDINGS) return [...rooms]
  return rooms.filter((room) => room.building_group === building)
}

/** "Next: Baze de date at 14:00", or "Next: Baze de date" when the window is open-ended. */
export function formatNextClassNote(item: FreeRoomItem): string | null {
  if (!item.next_class_subject) return null
  return item.free_until_time
    ? `Next: ${item.next_class_subject} at ${item.free_until_time}`
    : `Next: ${item.next_class_subject}`
}
