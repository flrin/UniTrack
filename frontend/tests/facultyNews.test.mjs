import assert from 'node:assert/strict'
import { after, before, beforeEach, describe, it } from 'node:test'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { createTestViteServer, installWindowStorage } from './helpers/testServer.mjs'

let server
let newsService
let newsUtils
let feedModule
let toastModule
let originalFetch
let storage

const ITEM_UNREAD = {
  id: 'a-new',
  title: 'Examene restante in ianuarie',
  summary: 'Programarea examenelor de restanta.',
  url: 'https://www.cs.ubbcluj.ro/anunturi/examene-restante/',
  language: 'ro',
  source_section: 'main_ro',
  category: 'Schedule/Exams',
  published_at: '2026-11-05T08:00:00Z',
  scraped_at: '2026-11-05T09:00:00Z',
  is_read: false,
}

const ITEM_READ = {
  id: 'a-old',
  title: 'Bursa Erasmus',
  summary: null,
  url: 'https://example.org/bursa',
  language: 'en',
  source_section: 'news_en',
  category: 'Scholarships',
  published_at: null,
  scraped_at: '2026-11-01T09:00:00Z',
  is_read: true,
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

function viewProps(overrides = {}) {
  return {
    loaded: true,
    error: null,
    items: [ITEM_UNREAD, ITEM_READ],
    unreadCount: 1,
    category: 'All',
    language: 'all',
    busy: false,
    note: null,
    toastMessage: null,
    onCategoryChange: () => {},
    onLanguageChange: () => {},
    onMarkAllRead: () => {},
    onRefresh: () => {},
    onOpenItem: () => {},
    onDismissToast: () => {},
    ...overrides,
  }
}

describe('Faculty news: service, utilities, and UI', () => {
  before(async () => {
    originalFetch = globalThis.fetch
    server = await createTestViteServer()
    newsService = await server.ssrLoadModule('/src/services/newsService.ts')
    newsUtils = await server.ssrLoadModule('/src/utils/news.ts')
    feedModule = await server.ssrLoadModule('/src/components/FacultyNewsFeed.tsx')
    toastModule = await server.ssrLoadModule('/src/components/ToastBanner.tsx')
  })

  beforeEach(() => {
    storage = installWindowStorage()
  })

  after(async () => {
    globalThis.fetch = originalFetch
    await server.close()
  })

  describe('request shape and parsing', () => {
    it('builds query strings and omits defaults', () => {
      assert.equal(newsService.buildNewsPath(), '/api/news')
      assert.equal(newsService.buildNewsPath({ language: 'all' }), '/api/news')
      assert.equal(
        newsService.buildNewsPath({ category: 'Scholarships', language: 'en', unreadOnly: true, limit: 10, offset: 20 }),
        '/api/news?category=Scholarships&language=en&unread_only=true&limit=10&offset=20',
      )
    })

    it('parses valid items and rejects malformed ones', () => {
      const parsed = newsService.parseAnnouncementItem(ITEM_READ)
      assert.equal(parsed.language, 'en')
      assert.equal(parsed.summary, null)
      assert.equal(parsed.is_read, true)

      assert.equal(newsService.parseAnnouncementItem({ ...ITEM_READ, category: 'Sport' }), null)
      assert.equal(newsService.parseAnnouncementItem({ ...ITEM_READ, language: 'de' }), null)
      assert.equal(newsService.parseAnnouncementItem({ ...ITEM_READ, is_read: 'yes' }), null)
      assert.equal(newsService.parseAnnouncementItem(null), null)
    })

    it('loads the feed with the bearer token and drops malformed items', async () => {
      const calls = []
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), headers: init.headers })
        return jsonResponse({ items: [ITEM_UNREAD, { id: 'broken' }], unread_count: 4 })
      }

      const feed = await newsService.getNewsFeed(
        { category: 'Scholarships', language: 'en', limit: 10 },
        { token: 'tok-1' },
      )

      assert.equal(feed.items.length, 1)
      assert.equal(feed.unread_count, 4)
      assert.ok(calls[0].url.includes('/api/news?category=Scholarships&language=en&limit=10'))
      assert.equal(calls[0].headers.Authorization, 'Bearer tok-1')
      globalThis.fetch = originalFetch
    })

    it('rejects a feed response that is not an items list', async () => {
      globalThis.fetch = async () => jsonResponse({ unread_count: 0 })
      await assert.rejects(newsService.getNewsFeed({}, { token: 't' }), /items array/)
      globalThis.fetch = originalFetch
    })

    it('marks one item read and returns the new unread count', async () => {
      const calls = []
      globalThis.fetch = async (url, init) => {
        calls.push({ url: String(url), method: init.method })
        return jsonResponse({ unread_count: 2 })
      }
      const count = await newsService.markNewsRead('a/b c', { token: 't' })
      assert.equal(count, 2)
      assert.equal(calls[0].method, 'POST')
      assert.ok(calls[0].url.endsWith('/api/news/a%2Fb%20c/read'))
      globalThis.fetch = originalFetch
    })

    it('marks all read and refreshes, parsing the refresh result', async () => {
      globalThis.fetch = async (url) => {
        if (String(url).endsWith('/read-all')) return jsonResponse({ unread_count: 0 })
        return jsonResponse({ created: 3, total: 40, failed_sources: ['https://x/feed/'] })
      }
      assert.equal(await newsService.markAllNewsRead({ token: 't' }), 0)
      const refreshed = await newsService.refreshNewsFeed({ token: 't' })
      assert.deepEqual(refreshed, { created: 3, total: 40, failed_sources: ['https://x/feed/'] })
      globalThis.fetch = originalFetch
    })

    it('surfaces the server detail when a refresh is rejected with 502', async () => {
      globalThis.fetch = async () =>
        jsonResponse({ detail: 'No faculty news source could be reached' }, 502)
      await assert.rejects(newsService.refreshNewsFeed({ token: 't' }), /No faculty news source/)
      globalThis.fetch = originalFetch
    })
  })

  describe('utilities', () => {
    it('finds announcements newer than the last seen one', () => {
      const items = [
        { ...ITEM_UNREAD, id: 'n3' },
        { ...ITEM_UNREAD, id: 'n2' },
        { ...ITEM_UNREAD, id: 'n1' },
      ]
      assert.deepEqual(newsUtils.findNewAnnouncements(items, null), [])
      assert.deepEqual(newsUtils.findNewAnnouncements(items, 'n1').map((i) => i.id), ['n3', 'n2'])
      assert.deepEqual(newsUtils.findNewAnnouncements(items, 'n3'), [])
      // If the last seen item has scrolled out of the window, everything fetched counts as new.
      assert.equal(newsUtils.findNewAnnouncements(items, 'gone').length, 3)
      assert.equal(newsUtils.newestAnnouncementId(items), 'n3')
      assert.equal(newsUtils.newestAnnouncementId([]), null)
    })

    it('formats dates in campus time and handles bad input', () => {
      // 07:30 UTC is 09:30 in Bucharest.
      assert.equal(newsUtils.formatNewsDate('2026-11-02T07:30:00Z'), '2 Nov 2026')
      assert.equal(newsUtils.formatNewsDate('2026-11-02T22:30:00Z'), '3 Nov 2026')
      assert.equal(newsUtils.formatNewsDate('not a date'), '')
    })

    it('labels links and maps categories to pill classes', () => {
      assert.equal(newsUtils.linkLabel('https://www.cs.ubbcluj.ro/anunturi/x'), 'Read on cs.ubbcluj.ro ↗')
      assert.equal(newsUtils.linkLabel('https://example.org/x'), 'Open link ↗')
      assert.equal(newsUtils.linkLabel('::bad::'), 'Open link ↗')
      assert.equal(newsUtils.categoryClass('Tuition/Admin'), 'news-pill--tuition')
      assert.equal(newsUtils.categoryClass('General'), 'news-pill--general')
    })
  })

  describe('rendering', () => {
    it('shows loading and empty states', () => {
      const loading = renderToStaticMarkup(
        React.createElement(feedModule.FacultyNewsView, viewProps({ loaded: false, items: [] })),
      )
      assert.ok(loading.includes('Loading announcements'))

      const empty = renderToStaticMarkup(
        React.createElement(feedModule.FacultyNewsView, viewProps({ items: [] })),
      )
      assert.ok(empty.includes('No announcements for this filter.'))
    })

    it('renders the unread badge, unread dot only on unread items, and safe external links', () => {
      const markup = renderToStaticMarkup(React.createElement(feedModule.FacultyNewsView, viewProps()))

      assert.ok(markup.includes('aria-label="1 unread"'))
      assert.equal(markup.split('news-unread-dot').length - 1, 1)
      assert.ok(markup.includes('news-item--unread'))
      assert.ok(markup.includes('Read on cs.ubbcluj.ro ↗'))
      assert.ok(markup.includes('Open link ↗'))
      assert.equal(markup.split('rel="noreferrer"').length - 1, 2)
      assert.ok(markup.includes('target="_blank"'))
    })

    it('renders category and language chips with the active state', () => {
      const markup = renderToStaticMarkup(
        React.createElement(
          feedModule.FacultyNewsView,
          viewProps({ category: 'Scholarships', language: 'en' }),
        ),
      )
      for (const label of ['All', 'Scholarships', 'Internships', 'Tuition/Admin', 'Schedule/Exams', 'General', 'EN', 'RO']) {
        assert.ok(markup.includes(`>${label}</button>`), `missing chip ${label}`)
      }
      assert.ok(markup.includes('aria-pressed="true"'))
      assert.equal(markup.split('news-chip--active').length - 1, 2)
    })

    it('disables mark-all when nothing is unread and shows the toast', () => {
      const markup = renderToStaticMarkup(
        React.createElement(
          feedModule.FacultyNewsView,
          viewProps({ unreadCount: 0, toastMessage: '2 new faculty announcements' }),
        ),
      )
      assert.ok(markup.includes('Mark all read</button>') && markup.includes('disabled=""'))
      assert.ok(markup.includes('role="status"'))
      assert.ok(markup.includes('2 new faculty announcements'))
    })

    it('renders the toast component with a dismiss control', () => {
      const markup = renderToStaticMarkup(
        React.createElement(toastModule.default, { message: 'Hello', onDismiss: () => {} }),
      )
      assert.ok(markup.includes('toast-banner'))
      assert.ok(markup.includes('aria-label="Dismiss notification"'))
    })
  })
})
