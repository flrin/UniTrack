import { useEffect, useState } from 'react'
import { getNewsFeed } from '../services/newsService'
import { sendBrowserNotification } from '../services/notificationService'
import { NEWS_NOTIFY_LIMIT, findNewAnnouncements, newestAnnouncementId } from '../utils/news'

export const LAST_SEEN_NEWS_KEY = 'unitrack.news.last_seen_id'
export const NEWS_POLL_MS = 5 * 60_000
const NOTIFY_POLL_LIMIT = 10

export interface NewsToast {
  id: number
  message: string
}

function readLastSeen(): string | null {
  try {
    return window.localStorage.getItem(LAST_SEEN_NEWS_KEY)
  } catch {
    return null
  }
}

function writeLastSeen(id: string): void {
  try {
    window.localStorage.setItem(LAST_SEEN_NEWS_KEY, id)
  } catch {
    // Storage blocked: the worst case is a repeated notification on the next visit.
  }
}

/**
 * Polls the newest announcements (every 5 minutes and on window focus) and alerts on new ones.
 * Browser notifications go out only when permission is granted. The in-app toast always shows.
 */
export function useNewsNotifications(): { toast: NewsToast | null; dismissToast: () => void } {
  const [toast, setToast] = useState<NewsToast | null>(null)

  useEffect(() => {
    let controller: AbortController | null = null

    const check = () => {
      controller?.abort()
      const current = new AbortController()
      controller = current
      getNewsFeed({ limit: NOTIFY_POLL_LIMIT }, { signal: current.signal })
        .then(({ items }) => {
          if (current.signal.aborted || items.length === 0) return
          const lastSeen = readLastSeen()
          const fresh = findNewAnnouncements(items, lastSeen)
          const newest = newestAnnouncementId(items)
          if (newest !== null && newest !== lastSeen) writeLastSeen(newest)
          if (fresh.length === 0) return

          for (const item of fresh.slice(0, NEWS_NOTIFY_LIMIT)) {
            sendBrowserNotification('New faculty announcement', {
              body: item.title,
              tag: `news-${item.id}`,
            })
          }
          setToast({
            id: Date.now(),
            message:
              fresh.length === 1
                ? `New announcement: ${fresh[0].title}`
                : `${fresh.length} new faculty announcements`,
          })
        })
        .catch(() => {
          // A failed poll is retried on the next tick or focus event.
        })
    }

    check()
    const timer = window.setInterval(check, NEWS_POLL_MS)
    window.addEventListener('focus', check)
    return () => {
      controller?.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
    }
  }, [])

  return { toast, dismissToast: () => setToast(null) }
}
