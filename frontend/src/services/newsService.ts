import { buildApiUrl, getAuthToken, readErrorDetail } from './apiClient'
import type {
  AnnouncementItem,
  NewsCategory,
  NewsFeed,
  NewsLanguage,
  NewsQuery,
  NewsRefreshResult,
} from '../types/news'

const CATEGORIES: readonly NewsCategory[] = ['Scholarships', 'Internships', 'Tuition/Admin', 'Schedule/Exams', 'General']
const LANGUAGES: readonly NewsLanguage[] = ['ro', 'en']

interface RequestOptions {
  token?: string
  signal?: AbortSignal
}

function getAuthHeaders(token?: string): Record<string, string> {
  const authToken = (token ?? getAuthToken() ?? '').trim()
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`
  }
  return headers
}

export function buildNewsPath(query: NewsQuery = {}): string {
  const params = new URLSearchParams()
  if (query.category) params.set('category', query.category)
  if (query.language && query.language !== 'all') params.set('language', query.language)
  if (query.unreadOnly) params.set('unread_only', 'true')
  if (query.limit !== undefined) params.set('limit', String(query.limit))
  if (query.offset !== undefined) params.set('offset', String(query.offset))
  const qs = params.toString()
  return qs ? `/api/news?${qs}` : '/api/news'
}

/** Parses one announcement. Returns null when a required field is missing or malformed. */
export function parseAnnouncementItem(raw: unknown): AnnouncementItem | null {
  if (typeof raw !== 'object' || raw === null) return null
  const record = raw as Record<string, unknown>
  const category = record.category
  const language = record.language
  if (
    typeof record.id !== 'string' ||
    typeof record.title !== 'string' ||
    typeof record.url !== 'string' ||
    typeof record.scraped_at !== 'string' ||
    typeof record.is_read !== 'boolean' ||
    !CATEGORIES.includes(category as NewsCategory) ||
    !LANGUAGES.includes(language as NewsLanguage)
  ) {
    return null
  }
  return {
    id: record.id,
    title: record.title,
    summary: typeof record.summary === 'string' && record.summary.trim() ? record.summary : null,
    url: record.url,
    language: language as NewsLanguage,
    source_section: typeof record.source_section === 'string' ? record.source_section : '',
    category: category as NewsCategory,
    published_at: typeof record.published_at === 'string' ? record.published_at : null,
    scraped_at: record.scraped_at,
    is_read: record.is_read,
  }
}

function parseFeed(raw: unknown): NewsFeed {
  if (typeof raw !== 'object' || raw === null || !Array.isArray((raw as { items?: unknown }).items)) {
    throw new Error('Malformed news response: expected an items array')
  }
  const record = raw as { items: unknown[]; unread_count?: unknown }
  return {
    items: record.items
      .map((item) => parseAnnouncementItem(item))
      .filter((item): item is AnnouncementItem => item !== null),
    unread_count: typeof record.unread_count === 'number' ? record.unread_count : 0,
  }
}

function readUnreadCount(raw: unknown): number {
  const count = typeof raw === 'object' && raw !== null ? (raw as { unread_count?: unknown }).unread_count : undefined
  return typeof count === 'number' ? count : 0
}

async function requestJson(
  path: string,
  method: 'GET' | 'POST',
  options: RequestOptions,
  fallbackMessage: string,
): Promise<unknown> {
  const response = await fetch(buildApiUrl(path), {
    method,
    headers: getAuthHeaders(options.token),
    signal: options.signal,
  })
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, fallbackMessage))
  }
  return (await response.json()) as unknown
}

export async function getNewsFeed(query: NewsQuery = {}, options: RequestOptions = {}): Promise<NewsFeed> {
  const raw = await requestJson(buildNewsPath(query), 'GET', options, 'Could not load faculty news')
  return parseFeed(raw)
}

/** Marks one announcement read. Resolves to the new unread count. */
export async function markNewsRead(id: string, options: RequestOptions = {}): Promise<number> {
  const raw = await requestJson(
    `/api/news/${encodeURIComponent(id)}/read`,
    'POST',
    options,
    'Could not mark the announcement as read',
  )
  return readUnreadCount(raw)
}

/** Marks every announcement read. Resolves to the new unread count. */
export async function markAllNewsRead(options: RequestOptions = {}): Promise<number> {
  const raw = await requestJson('/api/news/read-all', 'POST', options, 'Could not mark announcements as read')
  return readUnreadCount(raw)
}

/** Asks the backend to scrape cs.ubbcluj.ro now. Rejects with the server's detail on 502. */
export async function refreshNewsFeed(options: RequestOptions = {}): Promise<NewsRefreshResult> {
  const raw = await requestJson('/api/news/refresh', 'POST', options, 'Could not refresh faculty news')
  const record = (raw ?? {}) as Record<string, unknown>
  return {
    created: typeof record.created === 'number' ? record.created : 0,
    total: typeof record.total === 'number' ? record.total : 0,
    failed_sources: Array.isArray(record.failed_sources)
      ? record.failed_sources.filter((value): value is string => typeof value === 'string')
      : [],
  }
}
