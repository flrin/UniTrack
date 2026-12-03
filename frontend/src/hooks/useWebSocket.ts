import { useEffect, useRef, useState } from 'react'
import { getAuthToken } from '../services/apiClient'
import { connectRealtime, type WsStatus } from '../services/wsClient'
import type { RealtimeEnvelope } from '../types/broadcast'

/**
 * Keeps one authenticated socket open for `path` (for example `/ws/user`) while the component is mounted.
 * `onMessage` may change on every render; the latest one is always called. Returns the connection status.
 */
export function useWebSocket(path: string | null, onMessage: (event: RealtimeEnvelope) => void): WsStatus {
  const [status, setStatus] = useState<WsStatus>('idle')
  const handlerRef = useRef(onMessage)

  useEffect(() => {
    handlerRef.current = onMessage
  })

  useEffect(() => {
    const token = getAuthToken()
    if (!path || !token) {
      setStatus('idle')
      return
    }
    return connectRealtime({
      path,
      token,
      onMessage: (event) => handlerRef.current(event),
      onStatusChange: setStatus,
    })
  }, [path])

  return status
}
