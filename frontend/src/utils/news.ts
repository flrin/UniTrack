import { CAMPUS_TIME_ZONE } from './commute'
import type { AnnouncementItem, NewsCategory } from '../types/news'

export const NEWS_CATEGORIES: readonly NewsCategory[] = [
  'Scholarships',
  'Internships',
  'Tuition/Admin',
  'Schedule/Exams',
  'General',
]

/** At most this many browser notifications per poll, so a backlog does not flood the user. */
export const NEWS_NOTIFY_LIMIT = 3

const CATEGORY_CLASS: Record<NewsCategory, string> = {
  Scholarships: 'news-pill--scholarships',
  Internships: 'news-pill--internships',
  'Tuition/Admin': 'news-pill--tuition',
  'Schedule/Exams': 'news-pill--schedule',
  General: 'news-pill--general',
}

const dateFormatter = new Intl.DateTimeFormat('en-GB', {
  day: 'numeric',
  month: 'short',
  year: 'numeric',
  timeZone: CAMPUS_TIME_ZONE,
})

export function categoryClass(category: NewsCategory): string {
  return CATEGORY_CLASS[category]
}

/** "2 Nov 2026" in campus time. Empty string for an unparseable value. */
export function formatNewsDate(iso: string): string {
  const date = new Date(iso)
  return Number.isNaN(date.getTime()) ? '' : dateFormatter.format(date)
}

/** Label for the outbound link: UBB hosts get the site name, anything else a generic label. */
export function linkLabel(url: string): string {
  try {
    return new URL(url).hostname.endsWith('ubbcluj.ro') ? 'Read on cs.ubbcluj.ro ↗' : 'Open link ↗'
  } catch {
    return 'Open link ↗'
  }
}

/**
 * Items newer than the last announcement the user was shown. `items` is newest first.
 * A null `lastSeenId` means this is the first visit: nothing is new yet (the baseline is set).
 * If `lastSeenId` has scrolled out of the fetched window, every fetched item counts as new.
 */
export function findNewAnnouncements(items: AnnouncementItem[], lastSeenId: string | null): AnnouncementItem[] {
  if (lastSeenId === null) return []
  const index = items.findIndex((item) => item.id === lastSeenId)
  return index === -1 ? [...items] : items.slice(0, index)
}

export function newestAnnouncementId(items: AnnouncementItem[]): string | null {
  return items.length > 0 ? items[0].id : null
}
