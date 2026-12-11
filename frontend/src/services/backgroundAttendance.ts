import type { Config } from '@transistorsoft/capacitor-background-geolocation'
import { isNativeApp } from '../platform/native'
import type { ScheduleItem } from '../types/student'
import { getActiveClasses } from '../utils/classTime'
import { buildApiUrl, getAuthToken } from './apiClient'

/** The endpoint the native plugin posts to while the phone is locked. */
export const BACKGROUND_CHECKIN_PATH = '/api/student/background-checkin'

/** How often the native app compares the schedule with the clock and starts or stops tracking. */
export const BACKGROUND_SYNC_INTERVAL_MS = 30_000

/** Location fix every 60 s even when the phone is still, so a seated student keeps checking in. */
export const BACKGROUND_HEARTBEAT_SECONDS = 60

export interface BackgroundTrackingSettings {
  /** Absolute URL of the background check-in endpoint. */
  url: string
  /** The student's bearer token, sent as the Authorization header. */
  token: string
  /** The class being attended. The plugin posts it as a body param. */
  classId: string
}

/**
 * Plugin configuration for one class. Plain data, so it can be tested without the native plugin.
 * The plugin posts the location as the request body (`rootProperty: '.'`), so the backend gets
 * `{ class_id, coords: { latitude, longitude }, ... }`.
 */
export function buildBackgroundConfig(settings: BackgroundTrackingSettings): Config {
  return {
    geolocation: {
      locationAuthorizationRequest: 'Always',
    },
    app: {
      stopOnTerminate: false,
      startOnBoot: true,
      heartbeatInterval: BACKGROUND_HEARTBEAT_SECONDS,
      notification: {
        title: 'UniTrack',
        text: 'Attendance check-in is running for your class.',
      },
    },
    http: buildHttpConfig(settings),
  }
}

/** The part of the config that changes when the class or the token changes. */
export function buildHttpConfig(settings: BackgroundTrackingSettings): NonNullable<Config['http']> {
  return {
    url: settings.url,
    method: 'POST',
    autoSync: true,
    rootProperty: '.',
    params: { class_id: settings.classId },
    headers: { Authorization: `Bearer ${settings.token}` },
  }
}

type PluginModule = typeof import('@transistorsoft/capacitor-background-geolocation')
type Plugin = PluginModule['default']

let pluginReady: Promise<void> | null = null
let trackedClassId: string | null = null
let trackedToken: string | null = null
let trackingStarted = false

async function loadPlugin(): Promise<Plugin> {
  const { default: BackgroundGeolocation } = await import('@transistorsoft/capacitor-background-geolocation')
  return BackgroundGeolocation
}

/**
 * Native only. Called at sign-out: stops background location so it stops posting with the old session.
 * The next sync sends the new token, because the tracked token no longer matches.
 */
export async function stopBackgroundAttendance(): Promise<void> {
  if (!isNativeApp() || !trackingStarted) return
  const BackgroundGeolocation = await loadPlugin()
  await BackgroundGeolocation.stop()
  trackingStarted = false
  trackedClassId = null
  trackedToken = null
}

/**
 * Native only. Starts background location while a class is running and stops it when none is.
 * Uses the first active class if several overlap. The foreground heartbeat keeps running alongside.
 */
export async function syncBackgroundAttendance(classes: readonly ScheduleItem[]): Promise<void> {
  if (!isNativeApp()) return

  const BackgroundGeolocation = await loadPlugin()
  const active = getActiveClasses(classes)[0]

  if (!active) {
    if (trackingStarted) {
      await BackgroundGeolocation.stop()
      trackingStarted = false
      trackedClassId = null
    }
    return
  }

  const token = getAuthToken()
  const url = buildApiUrl(BACKGROUND_CHECKIN_PATH)
  // Relative URLs only happen without VITE_API_BASE_URL. The plugin cannot post to those.
  if (!token || !/^https?:\/\//.test(url)) return

  const settings = { url, token, classId: active.class_id }
  if (!pluginReady) {
    pluginReady = BackgroundGeolocation.ready(buildBackgroundConfig(settings)).then(() => undefined)
    pluginReady.catch(() => {
      // Allow a retry on the next sync.
      pluginReady = null
    })
  }
  await pluginReady

  if (trackedClassId !== active.class_id || trackedToken !== token) {
    await BackgroundGeolocation.setConfig({ http: buildHttpConfig(settings) })
    trackedClassId = active.class_id
    trackedToken = token
  }

  if (!trackingStarted) {
    await BackgroundGeolocation.start()
    trackingStarted = true
  }
}
