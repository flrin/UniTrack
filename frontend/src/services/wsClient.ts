import { onAppResume } from '../platform/lifecycle'
import type { RealtimeEnvelope } from '../types/broadcast'

export const WS_RECONNECT_BASE_MS = 1_000
export const WS_RECONNECT_MAX_MS = 15_000
export const WS_PING_INTERVAL_MS = 25_000
/**
 * Silence longer than this on resume means the socket died while the app was suspended. Pings
 * stop in the background, so a healthy socket always has a recent frame.
 */
export const WS_RESUME_STALE_MS = WS_PING_INTERVAL_MS * 2
/** A connection open at least this long counts as healthy, so its next drop starts the backoff again. */
export const WS_STABLE_MS = 10_000
/** Quick failures in a row before giving up. A server that accepts and drops at once is not retried forever. */
export const WS_MAX_ATTEMPTS = 12
/** Backend close codes meaning "this token or subscription is not allowed". Retrying cannot help. */
const NO_RETRY_CLOSE_CODES: ReadonlySet<number> = new Set([4001, 4003])

export type WsStatus = 'idle' | 'connecting' | 'open' | 'closed'

export interface SocketLike {
  send(data: string): void
  close(): void
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onclose: ((event: { code: number }) => void) | null
}

export interface RealtimeOptions {
  path: string
  token: string
  onMessage: (event: RealtimeEnvelope) => void
  onStatusChange?: (status: WsStatus) => void
  /** Overrides for tests. Defaults: the global WebSocket, setTimeout, and the page origin. */
  url?: string
  createSocket?: (url: string) => SocketLike
  setTimer?: (callback: () => void, delayMs: number) => unknown
  clearTimer?: (handle: unknown) => void
  /** Calls the callback when the app returns to the foreground. Defaults to the platform's resume event. */
  onResume?: (callback: () => void) => () => void
}

/** Exponential backoff: 1 s, 2 s, 4 s, 8 s, then 15 s. */
export function nextReconnectDelay(attempt: number): number {
  const exponent = Math.min(Math.max(attempt, 0), 10)
  return Math.min(WS_RECONNECT_BASE_MS * 2 ** exponent, WS_RECONNECT_MAX_MS)
}

interface LocationLike {
  protocol: string
  host: string
}

function currentLocation(): LocationLike | null {
  if (typeof window === 'undefined' || !window.location) return null
  return { protocol: window.location.protocol, host: window.location.host }
}

function readApiBase(): string {
  return import.meta.env?.VITE_API_BASE_URL?.trim() ?? ''
}

/**
 * Builds the socket URL. An absolute API base (VITE_API_BASE_URL) wins; otherwise the page origin
 * is used, so the Vite `/ws` proxy works in development. The token is not put in the URL.
 */
export function buildWebSocketUrl(
  path: string,
  location: LocationLike | null = currentLocation(),
  apiBase: string = readApiBase(),
): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`
  if (/^https?:\/\//i.test(apiBase)) {
    const base = new URL(apiBase)
    return `${base.protocol === 'https:' ? 'wss:' : 'ws:'}//${base.host}${normalizedPath}`
  }
  if (!location) return normalizedPath
  return `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}${normalizedPath}`
}

/** Returns the envelope, or null for anything else (pong, error frames, malformed JSON). */
export function parseEnvelope(data: unknown): RealtimeEnvelope | null {
  if (typeof data !== 'string') return null
  let parsed: unknown
  try {
    parsed = JSON.parse(data)
  } catch {
    return null
  }
  if (typeof parsed !== 'object' || parsed === null) return null
  const record = parsed as Record<string, unknown>
  if (typeof record.type !== 'string' || typeof record.payload !== 'object' || record.payload === null) {
    return null
  }
  return {
    type: record.type,
    class_id: typeof record.class_id === 'string' ? record.class_id : null,
    payload: record.payload as Record<string, unknown>,
    timestamp: typeof record.timestamp === 'string' ? record.timestamp : '',
  }
}

/**
 * Opens an authenticated socket, reconnects with backoff after drops, and pings every 25 s.
 * Auth is sent as the first frame so the token stays out of the URL. Returns the disconnect function.
 */
export function connectRealtime(options: RealtimeOptions): () => void {
  const url = options.url ?? buildWebSocketUrl(options.path)
  const createSocket =
    options.createSocket ?? ((target: string) => new WebSocket(target) as unknown as SocketLike)
  const setTimer = options.setTimer ?? ((callback: () => void, delayMs: number) => setTimeout(callback, delayMs))
  const clearTimer = options.clearTimer ?? ((handle: unknown) => clearTimeout(handle as ReturnType<typeof setTimeout>))
  const onResume = options.onResume ?? onAppResume

  let socket: SocketLike | null = null
  let attempt = 0
  let openedAt: number | null = null
  let stopped = false
  // Set by disconnect and by a rejected token. Resume never reopens these.
  let closedForGood = false
  let connected = false
  let lastFrameAt: number | null = null
  let reconnectHandle: unknown = null
  let pingHandle: ReturnType<typeof setInterval> | null = null

  const setStatus = (status: WsStatus) => options.onStatusChange?.(status)
  const stopPing = () => {
    if (pingHandle !== null) {
      clearInterval(pingHandle)
      pingHandle = null
    }
  }
  const cancelReconnect = () => {
    if (reconnectHandle !== null) {
      clearTimer(reconnectHandle)
      reconnectHandle = null
    }
  }

  const open = () => {
    if (stopped) return
    setStatus('connecting')
    const current = createSocket(url)
    socket = current

    current.onopen = () => {
      openedAt = Date.now()
      connected = true
      lastFrameAt = Date.now()
      current.send(JSON.stringify({ type: 'auth', token: options.token }))
      stopPing()
      pingHandle = setInterval(() => current.send(JSON.stringify({ type: 'ping' })), WS_PING_INTERVAL_MS)
      setStatus('open')
    }

    current.onmessage = (event) => {
      lastFrameAt = Date.now()
      const envelope = parseEnvelope(event.data)
      if (envelope) options.onMessage(envelope)
    }

    current.onclose = (event) => {
      stopPing()
      connected = false
      if (socket === current) socket = null
      setStatus('closed')
      if (NO_RETRY_CLOSE_CODES.has(event.code)) {
        stopped = true
        closedForGood = true
        return
      }
      if (stopped) return
      // Only a connection that stayed up resets the backoff; a fast open-then-close keeps counting.
      if (openedAt !== null && Date.now() - openedAt >= WS_STABLE_MS) attempt = 0
      openedAt = null
      if (attempt >= WS_MAX_ATTEMPTS) {
        stopped = true
        return
      }
      const delay = nextReconnectDelay(attempt)
      attempt += 1
      reconnectHandle = setTimer(open, delay)
    }
  }

  // Coming back to the foreground: a socket that was silent for too long is replaced at once,
  // instead of waiting out the backoff or the retry limit.
  const resume = () => {
    if (closedForGood) return
    const healthy = connected && lastFrameAt !== null && Date.now() - lastFrameAt < WS_RESUME_STALE_MS
    if (healthy) return

    cancelReconnect()
    stopPing()
    const stale = socket
    socket = null
    connected = false
    if (stale) {
      // Detach the handlers first so this close does not schedule a second reconnect.
      stale.onopen = null
      stale.onmessage = null
      stale.onclose = null
      stale.close()
    }
    attempt = 0
    stopped = false
    open()
  }

  const unsubscribeResume = onResume(resume)

  open()

  return () => {
    stopped = true
    closedForGood = true
    unsubscribeResume()
    stopPing()
    cancelReconnect()
    const current = socket
    socket = null
    current?.close()
  }
}
