# Feature 04 Plan: Faculty News & Announcement Feed (`cs.ubbcluj.ro`)

- **Branch Name:** `feat/v2-faculty-news` (from `v2` after merging `#03`)
- **Depends On:** `#03` (`notificationService.ts` + in-app toast banner)
- **Consumed By:** Standalone news feed on Student & Teacher views (also establishes the FastAPI background periodic scheduler reused cleanly for schedule/news refreshes)
- **README Sections to Update:** Data Models (`FacultyAnnouncement`, `UserAnnouncementState`), Scraping Targets (`cs.ubbcluj.ro` RO/EN + sidebar + RSS), API Contracts (`/api/news`, `/api/news/{id}/read`, `/api/news/refresh`), Env Vars (`NEWS_REFRESH_MINUTES`)

---

## 1. Goal & Behavior Summary
Scrape UBB Faculty of Mathematics & Computer Science announcements (`cs.ubbcluj.ro/anunturi/`, `/anunturi/anunturi-studenti/`, English `/news-announcements/`, sidebar sticky notices like *"Informații utile..."* / *"Anunțuri recente"*, and RSS feeds when available). Auto-tag articles into `Scholarships`, `Internships`, `Tuition/Admin`, `Schedule/Exams`, or `General`, deduplicate in SQLite/PostgreSQL, refresh periodically in the background, support category/language filtering & unread tracking, and notify users via Browser Notifications when new announcements arrive.

---

## 2. Database Models (`backend/models.py`)

### 2.1 `FacultyAnnouncement(Base)` (`__tablename__ = "faculty_announcements"`)
| Column | Type | Constraints / Default | Notes |
| --- | --- | --- | --- |
| `id` | `String` | `primary_key=True` | SHA-256 hex digest of canonical `source_url` (or `f"sidebar:{normalized_title}:{date}"` when permalink absent) |
| `title` | `String` | `nullable=False` | Cleaned announcement title |
| `summary` | `String` | `nullable=True` | First ~300 chars snippet / plain-text excerpt |
| `url` | `String` | `nullable=False` | Target link on `cs.ubbcluj.ro` (or external internship link) |
| `language` | `String` | `nullable=False, index=True` | `"ro"` or `"en"` |
| `source_section` | `String` | `nullable=False` | `"main_ro"`, `"students_ro"`, `"news_en"`, `"sidebar"`, `"rss"` |
| `category` | `String` | `nullable=False, index=True` | `"Scholarships"`, `"Internships"`, `"Tuition/Admin"`, `"Schedule/Exams"`, `"General"` |
| `published_at` | `DateTime(timezone=True)` | `nullable=True, index=True` | Parsed post date or fallback `scraped_at` |
| `scraped_at` | `DateTime(timezone=True)` | `nullable=False` | UTC timestamp of first ingestion |

### 2.2 `UserAnnouncementRead(Base)` (`__tablename__ = "user_announcement_reads"`)
Stores read state per user (`UniqueConstraint("user_id", "announcement_id")`):
- `id` (`String` PK), `user_id` (`ForeignKey("users.id", ondelete="CASCADE")`), `announcement_id` (`ForeignKey("faculty_announcements.id", ondelete="CASCADE")`), `read_at` (`DateTime(timezone=True)`).

---

## 3. Scraper & Rule Classifier (`backend/news_scraper.py`)

1. **Sources (configurable defaults, overridable via env or function args for tests):**
   - `https://www.cs.ubbcluj.ro/anunturi/` (`language="ro"`, `source_section="main_ro"`)
   - `https://www.cs.ubbcluj.ro/anunturi/anunturi-studenti/` (`language="ro"`, `source_section="students_ro"`)
   - `https://www.cs.ubbcluj.ro/news-announcements/` (`language="en"`, `source_section="news_en"`)
   - Optional RSS check (`/anunturi/feed/`, `/news-announcements/feed/`) using standard `xml.etree.ElementTree` (no extra feedparser dependency needed!).
2. **Sidebar & Sticky Notice Extraction (defensive):** Selector order, first non-empty result wins: `aside`, `nav`, `[class*=widget]`, `#sidebar`, then a fallback scan of every `a[href*='/anunturi/']` or `a[href*='/news-announcements/']` inside `<main>` or `<body>`. Section titles match case-insensitively and accent-insensitively (`Informatii utile` matches `Informații utile`), so theme changes or accent stripping don't break matching. Fixtures: three realistic layouts (classic widget sidebar, block-theme `nav`, no sidebar).
   - Using `BeautifulSoup4` on the main pages, parse `<aside>`, `.widget`, `#sidebar`, and `ul li a` blocks titled `"Informații utile"`, `"Anunțuri recente"`, `"Recent Posts"`, extracting `(title, href)` and hashing `sha256(f"sidebar:{url_or_title}")` so sidebar items without post dates don't duplicate on every poll.
3. **Deterministic Bilingual Classifier (`classify_announcement(title, summary) -> str`):**
   - `Scholarships`: `bursa`, `burse`, `bursier`, `scholarship`, `sociala`, `performanta`, `erasmus`
   - `Internships`: `practica`, `internship`, `job`, `cariera`, `career`, `stagiu`, `companii`, `practica.cs.ubbcluj.ro`
   - `Tuition/Admin`: `taxa`, `taxe`, `plata`, `scolarizare`, `inmatriculare`, `inscriere`, `regulament`, `secretariat`, `tuition`, `fee`, `administrative`
   - `Schedule/Exams`: `orar`, `examen`, `examene`, `restante`, `restanta`, `mariri`, `sesiune`, `colocviu`, `schedule`, `exam`, `retake`
   - Default -> `General`
4. **Background Periodic Refresh (`main.py` FastAPI `lifespan`):**
   - Spawn an `asyncio` background task inside FastAPI `lifespan` running every `NEWS_REFRESH_MINUTES` (default `120`). When `NEWS_REFRESH_MINUTES=0`, as in tests, the lifespan hook returns before creating the task, so there is no background work and test runners exit cleanly. `POST /api/news/refresh` still works calling `refresh_faculty_news()` in a threadpool (`run_in_threadpool`) so `httpx` never blocks the event loop.

---

## 4. Pydantic Schemas & REST Endpoints

### 4.1 Schemas (`backend/schemas.py`)
```python
class AnnouncementItem(BaseModel):
    id: str
    title: str
    summary: Optional[str] = None
    url: str
    language: str
    source_section: str
    category: str
    published_at: Optional[datetime] = None
    scraped_at: datetime
    is_read: bool = False
```

### 4.2 Endpoints (`backend/main.py`)
- **`GET /api/news`** (`Depends(get_current_user_id)`):
  - Query params: `category` (optional), `language` (`"ro" | "en" | "all"`), `unread_only` (`bool = False`), `limit` (`int = 30, le=100`), `offset` (`int = 0`).
  - Left-joins `UserAnnouncementRead` for `user_id` to populate `is_read`. Returns `{ "items": List[AnnouncementItem], "unread_count": int }`.
- **`POST /api/news/{announcement_id}/read`** (`Depends(get_current_user_id)`):
  - Idempotently marks an item read and returns `{"unread_count": int}`.
- **`POST /api/news/read-all`** (`Depends(get_current_user_id)`):
  - Marks all current announcements read for the user.
- **`POST /api/news/refresh`** (`Depends(get_current_user_id)`):
  - Triggers immediate `refresh_faculty_news(db)` on demand, returning `{"created": int, "total": int}`.

---

## 5. Frontend Implementation

### 5.1 Types, Service & Hook
- `frontend/src/types/news.ts` & `frontend/src/services/newsService.ts`: `getNewsFeed(filters)`, `markNewsRead(id)`, `markAllNewsRead()`, `refreshNewsFeed()`.
- **Notification Check Hook (`frontend/src/hooks/useNewsNotifications.ts`):**
  - Polls `/api/news?limit=10` every 5 minutes (or on focus) while app is open; compares newest announcement `scraped_at` / `id` against `localStorage` `unitrack.news.last_seen_id`. If new items appear after initial load, dispatches `sendBrowserNotification("New Faculty Announcement", { body: item.title, tag: "news-${item.id}" })` via `#03`'s `notificationService.ts`.

### 5.2 UI Components (`Clean Light Blue`)
- **`frontend/src/components/FacultyNewsFeed.tsx` + `.css`:**
  - Placed in Student `Campus` tab (and Teacher `Planning & Calendar` tab) with an unread badge counter on the tab button.
  - **Filter Bar:** Category chips (`All`, `Scholarships`, `Internships`, `Tuition/Admin`, `Schedule/Exams`, `General`), Language toggle (`All` / `EN` / `RO`), `"Mark all read"`, and `"Refresh"` button.
  - **Cards:** Category color pill (`Scholarships` emerald, `Internships` sky blue, `Tuition/Admin` amber, `Schedule/Exams` rose), unread blue dot indicator on unseen posts, Romanian/English badge, relative date, summary, and external `"Read on cs.ubbcluj.ro ↗"` link (auto-marks as read on click).

---

## 6. Testing & Verification
- **Backend (`backend/test_news_api.py`):**
  1. HTML parser test with fixture mirroring `cs.ubbcluj.ro` WordPress archive posts + sidebar sticky widget + RSS XML fixture -> validates deduplication and category tagging (`Scholarships`, `Internships`, `Tuition/Admin`, `Schedule/Exams`).
  2. Pagination, category/language filtering, unread count calculation, mark-read & read-all idempotency.
- **Frontend (`frontend/tests/facultyNews.test.mjs`):**
  - Tests service URL params, read-state updates, unread count badge, and SSR rendering of category chips and external links.
- **Update `README.md` and merge `feat/v2-faculty-news` into `v2`.**
