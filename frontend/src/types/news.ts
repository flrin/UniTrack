export type NewsCategory = 'Scholarships' | 'Internships' | 'Tuition/Admin' | 'Schedule/Exams' | 'General'

export type NewsLanguage = 'ro' | 'en'

export type NewsLanguageFilter = 'all' | NewsLanguage

/** Mirrors backend `AnnouncementItem`. */
export interface AnnouncementItem {
  id: string
  title: string
  summary: string | null
  url: string
  language: NewsLanguage
  source_section: string
  category: NewsCategory
  published_at: string | null
  scraped_at: string
  is_read: boolean
}

export interface NewsQuery {
  category?: NewsCategory
  language?: NewsLanguageFilter
  unreadOnly?: boolean
  limit?: number
  offset?: number
}

/** Mirrors backend `NewsFeedResponse`. unread_count covers all announcements, ignoring filters. */
export interface NewsFeed {
  items: AnnouncementItem[]
  unread_count: number
}

/** Mirrors backend `NewsRefreshResult`. */
export interface NewsRefreshResult {
  created: number
  total: number
  failed_sources: string[]
}
