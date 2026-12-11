import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type { CalendarSubscription } from '../types/calendarFeed'

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

function authHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) headers['Authorization'] = `Bearer ${authToken}`
  return headers
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function parseCalendarSubscription(raw: unknown): CalendarSubscription | null {
  if (!isRecord(raw)) return null
  const { calendar_token: token, feed_url: feedUrl, webcal_url: webcalUrl } = raw
  if (typeof token !== 'string' || token === '') return null
  if (typeof feedUrl !== 'string' || typeof webcalUrl !== 'string') return null
  return { calendarToken: token, feedUrl, webcalUrl }
}

async function readSubscription(response: Response, fallback: string): Promise<CalendarSubscription> {
  if (!response.ok) throw new Error(await readErrorDetail(response, fallback))
  const subscription = parseCalendarSubscription(await response.json())
  if (!subscription) throw new Error('Malformed calendar response from server.')
  return subscription
}

/** The signed-in user's feed link. Creates a token the first time. */
export async function getCalendarSubscription(options: RequestOptions = {}): Promise<CalendarSubscription> {
  const response = await fetch(buildApiUrl('/api/calendar/token'), {
    method: 'GET',
    headers: authHeaders(options.token),
    signal: options.signal,
  })
  return readSubscription(response, 'Could not load your calendar link')
}

/** Issues a new token. The previous feed URL stops working immediately. */
export async function rotateCalendarSubscription(options: RequestOptions = {}): Promise<CalendarSubscription> {
  const response = await fetch(buildApiUrl('/api/calendar/token/rotate'), {
    method: 'POST',
    headers: authHeaders(options.token),
    signal: options.signal,
  })
  return readSubscription(response, 'Could not regenerate your calendar link')
}

/** A one-off copy of the feed for apps that cannot subscribe. The feed needs no login header. */
export async function fetchCalendarSnapshot(feedUrl: string, options: { signal?: AbortSignal } = {}): Promise<Blob> {
  const response = await fetch(feedUrl, { method: 'GET', headers: { Accept: 'text/calendar' }, signal: options.signal })
  if (!response.ok) throw new Error(await readErrorDetail(response, 'Could not download the calendar snapshot'))
  return response.blob()
}
