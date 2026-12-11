import { useCallback, useEffect, useState } from 'react'
import ToastBanner from './ToastBanner'
import { NEWS_POLL_MS, useNewsNotifications } from '../hooks/useNewsNotifications'
import { getNewsFeed, markAllNewsRead, markNewsRead, refreshNewsFeed } from '../services/newsService'
import type { AnnouncementItem, NewsCategory, NewsLanguageFilter } from '../types/news'
import { NEWS_CATEGORIES, categoryClass, formatNewsDate, linkLabel } from '../utils/news'
import './FacultyNewsFeed.css'

export type CategoryFilter = 'All' | NewsCategory

const LANGUAGE_OPTIONS: ReadonlyArray<{ value: NewsLanguageFilter; label: string }> = [
  { value: 'all', label: 'All' },
  { value: 'en', label: 'EN' },
  { value: 'ro', label: 'RO' },
]

const CATEGORY_OPTIONS: readonly CategoryFilter[] = ['All', ...NEWS_CATEGORIES]

export interface FacultyNewsViewProps {
  loaded: boolean
  error: string | null
  items: AnnouncementItem[]
  unreadCount: number
  category: CategoryFilter
  language: NewsLanguageFilter
  busy: boolean
  note: string | null
  toastMessage: string | null
  onCategoryChange: (value: CategoryFilter) => void
  onLanguageChange: (value: NewsLanguageFilter) => void
  onMarkAllRead: () => void
  onRefresh: () => void
  onOpenItem: (id: string) => void
  onDismissToast: () => void
}

/** Presentational feed: filters, unread state, and links. Rendered directly by tests. */
export function FacultyNewsView({
  loaded,
  error,
  items,
  unreadCount,
  category,
  language,
  busy,
  note,
  toastMessage,
  onCategoryChange,
  onLanguageChange,
  onMarkAllRead,
  onRefresh,
  onOpenItem,
  onDismissToast,
}: FacultyNewsViewProps) {
  return (
    <section className="dashboard-card news-card">
      <div className="news-header">
        <h2>
          Faculty news
          {unreadCount > 0 && (
            <span className="news-badge" aria-label={`${unreadCount} unread`}>
              {unreadCount}
            </span>
          )}
        </h2>
        <div className="news-actions">
          <button className="secondary-button" disabled={busy} onClick={onRefresh} type="button">
            Refresh
          </button>
          <button
            className="secondary-button"
            disabled={busy || unreadCount === 0}
            onClick={onMarkAllRead}
            type="button"
          >
            Mark all read
          </button>
        </div>
      </div>
      <p className="intro">Announcements from the Faculty of Mathematics and Computer Science.</p>

      {toastMessage && <ToastBanner message={toastMessage} onDismiss={onDismissToast} />}
      {error && (
        <p className="error-message" role="alert">
          {error}
        </p>
      )}
      {note && <p className="news-note" role="status">{note}</p>}

      <div className="news-filters">
        <div aria-label="Filter by category" className="news-chips" role="group">
          {CATEGORY_OPTIONS.map((option) => (
            <button
              aria-pressed={category === option}
              className={`news-chip${category === option ? ' news-chip--active' : ''}`}
              key={option}
              onClick={() => onCategoryChange(option)}
              type="button"
            >
              {option}
            </button>
          ))}
        </div>
        <div aria-label="Filter by language" className="news-chips" role="group">
          {LANGUAGE_OPTIONS.map((option) => (
            <button
              aria-pressed={language === option.value}
              className={`news-chip${language === option.value ? ' news-chip--active' : ''}`}
              key={option.value}
              onClick={() => onLanguageChange(option.value)}
              type="button"
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {!loaded ? (
        <p className="schedule-empty">Loading announcements…</p>
      ) : items.length === 0 ? (
        <p className="schedule-empty">No announcements for this filter.</p>
      ) : (
        <ul className="news-list">
          {items.map((item) => {
            const when = item.published_at ?? item.scraped_at
            return (
              <li className={`news-item${item.is_read ? '' : ' news-item--unread'}`} key={item.id}>
                <div className="news-meta">
                  <span className={`news-pill ${categoryClass(item.category)}`}>{item.category}</span>
                  <span className="news-lang">{item.language.toUpperCase()}</span>
                  {!item.is_read && (
                    <span aria-label="Unread" className="news-unread-dot" role="img" title="Unread" />
                  )}
                  <time dateTime={when}>{formatNewsDate(when)}</time>
                </div>
                <h3 className="news-title">{item.title}</h3>
                {item.summary && <p className="news-summary">{item.summary}</p>}
                <a
                  className="news-link"
                  href={item.url}
                  onClick={() => onOpenItem(item.id)}
                  rel="noreferrer"
                  target="_blank"
                >
                  {linkLabel(item.url)}
                </a>
              </li>
            )
          })}
        </ul>
      )}
    </section>
  )
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** Faculty news card. Loads the filtered feed and keeps it fresh; notifications come from the hook. */
export default function FacultyNewsFeed() {
  const [category, setCategory] = useState<CategoryFilter>('All')
  const [language, setLanguage] = useState<NewsLanguageFilter>('all')
  const [items, setItems] = useState<AnnouncementItem[]>([])
  const [unreadCount, setUnreadCount] = useState(0)
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const { toast, dismissToast } = useNewsNotifications()

  const load = useCallback(
    (signal?: AbortSignal) =>
      getNewsFeed(
        { category: category === 'All' ? undefined : category, language },
        { signal },
      )
        .then((feed) => {
          setItems(feed.items)
          setUnreadCount(feed.unread_count)
          setError(null)
        })
        .catch((err: unknown) => {
          if (signal?.aborted) return
          setError(errorMessage(err))
        })
        .finally(() => setLoaded(true)),
    [category, language],
  )

  useEffect(() => {
    const controller = new AbortController()
    void load(controller.signal)
    const timer = window.setInterval(() => void load(), NEWS_POLL_MS)
    return () => {
      controller.abort()
      window.clearInterval(timer)
    }
  }, [load])

  const handleOpenItem = (id: string) => {
    setItems((previous) => previous.map((item) => (item.id === id ? { ...item, is_read: true } : item)))
    markNewsRead(id)
      .then(setUnreadCount)
      .catch(() => void load())
  }

  const handleMarkAllRead = () => {
    setBusy(true)
    markAllNewsRead()
      .then((count) => {
        setUnreadCount(count)
        setItems((previous) => previous.map((item) => ({ ...item, is_read: true })))
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false))
  }

  const handleRefresh = () => {
    setBusy(true)
    setNote(null)
    refreshNewsFeed()
      .then((result) => {
        setNote(
          result.failed_sources.length > 0
            ? `Added ${result.created}. Some sources could not be reached.`
            : `Added ${result.created} new announcement${result.created === 1 ? '' : 's'}.`,
        )
        return load()
      })
      .catch((err: unknown) => setError(errorMessage(err)))
      .finally(() => setBusy(false))
  }

  return (
    <FacultyNewsView
      busy={busy}
      category={category}
      error={error}
      items={items}
      language={language}
      loaded={loaded}
      note={note}
      onCategoryChange={setCategory}
      onDismissToast={dismissToast}
      onLanguageChange={setLanguage}
      onMarkAllRead={handleMarkAllRead}
      onOpenItem={handleOpenItem}
      onRefresh={handleRefresh}
      toastMessage={toast?.message ?? null}
      unreadCount={unreadCount}
    />
  )
}
