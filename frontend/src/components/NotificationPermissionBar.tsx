import { useState } from 'react'
import {
  getNotificationPermission,
  requestNotificationPermission,
  type NotificationPermissionState,
} from '../services/notificationService'
import './NotificationPermissionBar.css'

/** Only offer the prompt while the browser has not yet decided (`default`). */
export function shouldShowPermissionPrompt(permission: NotificationPermissionState): boolean {
  return permission === 'default'
}

export default function NotificationPermissionBar() {
  const [permission, setPermission] = useState<NotificationPermissionState>(() =>
    getNotificationPermission(),
  )

  if (!shouldShowPermissionPrompt(permission)) return null

  return (
    <div className="notification-bar" role="status">
      <p>Enable browser notifications for leave-now alerts and class broadcasts.</p>
      <button
        className="secondary-button"
        onClick={() => {
          void requestNotificationPermission().then(setPermission)
        }}
        type="button"
      >
        Enable notifications
      </button>
    </div>
  )
}
