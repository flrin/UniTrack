import { useEffect, useState } from 'react'
import { confirmAction } from '../platform/dialogs'
import { saveFile } from '../platform/files'
import { isNativeApp } from '../platform/native'
import { fetchCalendarSnapshot, getCalendarSubscription, rotateCalendarSubscription } from '../services/calendarFeedService'
import type { CalendarRole, CalendarSubscription } from '../types/calendarFeed'
import './CalendarSubscriptionCard.css'

export const REGENERATE_CONFIRMATION = 'Regenerate your calendar link? Old calendar subscriptions will stop syncing.'
export const SNAPSHOT_FILENAME = 'unitrack-schedule.ics'

const SYNC_ITEMS: Record<CalendarRole, readonly string[]> = {
  student: ['Classes & electives', 'Room moves & cancellations', 'Exams & pinned retakes', 'Confirmed office hours'],
  teacher: [
    'Assigned classes (lectures merged by group)',
    'Room moves & cancellations',
    'Exams you publish or teach',
    'Confirmed office hours',
  ],
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

interface ViewProps {
  subscription: CalendarSubscription
  role: CalendarRole
  busy: boolean
  notice: string | null
  onCopy: () => void
  onDownload: () => void
  onRegenerate: () => void
  /** webcal:// only works where a calendar app is registered, so the native apps hide it. */
  showSubscribeLink?: boolean
}

/** The link, its actions, and what the feed carries. Renders from props only, so it works without effects. */
export function CalendarSubscriptionView({
  subscription,
  role,
  busy,
  notice,
  onCopy,
  onDownload,
  onRegenerate,
  showSubscribeLink = true,
}: ViewProps) {
  return (
    <div className="calendar-feed">
      <p className="calendar-feed-note">
        Anyone with this link can read your schedule. It uses a private token, not your login ID, so keep it to yourself.
      </p>
      <label className="calendar-feed-label" htmlFor="calendar-feed-url">
        Feed URL
      </label>
      <input
        id="calendar-feed-url"
        className="calendar-feed-url"
        readOnly
        value={subscription.feedUrl}
        onFocus={(event) => event.currentTarget.select()}
      />
      <div className="calendar-feed-actions">
        <button type="button" onClick={onCopy} disabled={busy}>
          Copy feed URL
        </button>
        {showSubscribeLink ? (
          <a className="calendar-feed-subscribe" href={subscription.webcalUrl}>
            Subscribe via calendar app (webcal://)
          </a>
        ) : null}
        <button type="button" onClick={onDownload} disabled={busy}>
          Download .ics snapshot
        </button>
      </div>
      <ul className="calendar-feed-checklist" aria-label="What the feed includes">
        {SYNC_ITEMS[role].map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
      <div className="calendar-feed-danger">
        <p>
          Regenerating makes the current link stop working. Old calendar subscriptions will stop syncing, so add the new
          link to your calendar app afterwards.
        </p>
        <button type="button" className="calendar-feed-regenerate" onClick={onRegenerate} disabled={busy}>
          Regenerate Link (Revoke Old)
        </button>
      </div>
      {notice ? (
        <p className="calendar-feed-notice" role="status">
          {notice}
        </p>
      ) : null}
    </div>
  )
}

/** Loads the signed-in user's feed link and offers copy, subscribe, snapshot and regenerate actions. */
export default function CalendarSubscriptionCard({ role }: { role: CalendarRole }) {
  const [subscription, setSubscription] = useState<CalendarSubscription | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    getCalendarSubscription({ signal: controller.signal })
      .then((next) => setSubscription(next))
      .catch((err: unknown) => {
        if (!controller.signal.aborted) setLoadError(errorText(err))
      })
    return () => controller.abort()
  }, [])

  async function copyFeedUrl() {
    if (!subscription) return
    try {
      await navigator.clipboard.writeText(subscription.feedUrl)
      setNotice('Feed URL copied.')
    } catch {
      setNotice('Could not copy automatically. Select the URL and copy it manually.')
    }
  }

  async function downloadSnapshot() {
    if (!subscription) return
    setBusy(true)
    setNotice(null)
    try {
      const blob = await fetchCalendarSnapshot(subscription.feedUrl)
      await saveFile({ filename: SNAPSHOT_FILENAME, mimeType: 'text/calendar', content: blob })
      setNotice('Snapshot downloaded.')
    } catch (err) {
      setNotice(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  async function regenerateLink() {
    if (!(await confirmAction(REGENERATE_CONFIRMATION))) return
    setBusy(true)
    setNotice(null)
    try {
      const next = await rotateCalendarSubscription()
      setSubscription(next)
      setNotice('New link ready. Update the subscription in your calendar app.')
    } catch (err) {
      setNotice(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (loadError) return <p className="calendar-feed-error" role="alert">{loadError}</p>
  if (!subscription) return <p className="calendar-feed-loading">Loading your calendar link…</p>
  return (
    <CalendarSubscriptionView
      subscription={subscription}
      role={role}
      busy={busy}
      notice={notice}
      onCopy={() => void copyFeedUrl()}
      onDownload={() => void downloadSnapshot()}
      onRegenerate={() => void regenerateLink()}
      showSubscribeLink={!isNativeApp()}
    />
  )
}
