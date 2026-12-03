import type { CommuteLeg } from '../types/commute'
import { campusDateKey } from '../utils/commute'

/** 'unsupported' covers SSR, Node tests, and browsers without the Notifications API. */
export type NotificationPermissionState = NotificationPermission | 'unsupported'

export type CommuteAlertKind = 'warn' | 'now'

export interface TagStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

const SENT_STORAGE_KEY = 'unitrack.notifications.sent'

function createMemoryStorage(): TagStorage {
  const values = new Map<string, string>()
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value)
    },
  }
}

const memoryStorage = createMemoryStorage()

function defaultStorage(): TagStorage {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) return window.sessionStorage
  } catch {
    // Storage can be blocked by browser settings; fall through to memory.
  }
  return memoryStorage
}

export function getNotificationPermission(): NotificationPermissionState {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return window.Notification.permission
}

export async function requestNotificationPermission(): Promise<NotificationPermissionState> {
  if (getNotificationPermission() === 'unsupported') return 'unsupported'
  return window.Notification.requestPermission()
}

/** Shows a browser notification when permission is granted. Returns whether one was shown. */
export function sendBrowserNotification(title: string, options: { body: string; tag: string }): boolean {
  if (getNotificationPermission() !== 'granted') return false
  new window.Notification(title, { body: options.body, tag: options.tag })
  return true
}

/**
 * Tag for one leg's alert. It includes the campus day and the leave-by time, so the same weekly
 * class fires again next week.
 */
export function commuteTag(kind: CommuteAlertKind, leg: CommuteLeg): string {
  return `commute-${kind}-${leg.to_class_id}-${campusDateKey(leg.to_start_time)}-${leg.leave_by_time}`
}

function readSent(storage: TagStorage): Record<string, string> {
  try {
    const raw = storage.getItem(SENT_STORAGE_KEY)
    const parsed: unknown = raw ? JSON.parse(raw) : {}
    return typeof parsed === 'object' && parsed !== null ? (parsed as Record<string, string>) : {}
  } catch {
    return {}
  }
}

function writeSent(storage: TagStorage, value: Record<string, string>): void {
  try {
    storage.setItem(SENT_STORAGE_KEY, JSON.stringify(value))
  } catch {
    // Storage full or disabled: worst case a duplicate alert on reload.
  }
}

/**
 * True the first time `tag` is claimed on `dayKey`. Tags from other days are dropped, so the
 * stored set never grows past one campus day.
 */
export function claimTag(tag: string, dayKey: string, storage: TagStorage = defaultStorage()): boolean {
  const sent = readSent(storage)
  const kept: Record<string, string> = {}
  for (const [key, day] of Object.entries(sent)) {
    if (day === dayKey) kept[key] = day
  }
  if (kept[tag] !== undefined) {
    writeSent(storage, kept)
    return false
  }
  kept[tag] = dayKey
  writeSent(storage, kept)
  return true
}

/** Claims the leg's alert once per day, then shows the browser notification if allowed. */
export function notifyCommuteAlert(
  kind: CommuteAlertKind,
  leg: CommuteLeg,
  title: string,
  body: string,
  storage?: TagStorage,
): boolean {
  // Check permission first: claiming while not granted would suppress the alert after the user
  // enables notifications later in the same day.
  if (getNotificationPermission() !== 'granted') return false
  const tag = commuteTag(kind, leg)
  if (!claimTag(tag, campusDateKey(leg.to_start_time), storage)) return false
  return sendBrowserNotification(title, { body, tag })
}
