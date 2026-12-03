import './ToastBanner.css'

/** In-app alert that stays visible even when browser notifications are denied or unsupported. */
export default function ToastBanner({ message, onDismiss }: { message: string; onDismiss: () => void }) {
  return (
    <div className="toast-banner" role="status">
      <p className="toast-banner__message">{message}</p>
      <button
        aria-label="Dismiss notification"
        className="toast-banner__dismiss"
        onClick={onDismiss}
        type="button"
      >
        ×
      </button>
    </div>
  )
}
