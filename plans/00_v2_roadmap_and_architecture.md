# UniTrack v2 Master Roadmap & Shared Architecture

## 0. Pre-Branch Checklist (complete before cutting `feat/v2-teams-channel`)
1. Event names and payloads are locked in §3.6. Plans 05, 07, 09, 10, 11 and 14 emit only those names.
2. Cross-plan rules are locked: §3.7 (sibling resolver), §3.8 (auth and errors), §3.9 (migrations and env). Plan-level decisions: 10 (quiz anonymity and vote hashing), 12 (public reviews), 14 (booking constraints), 15 (calendar timing for delays, cancellations and deletes).
3. Confirm the local `v2` branch contains `issue16-implement-teacher-api`, then cut `feat/v2-teams-channel` from `v2`.

---

## 1. Git Branching & Delivery Workflow
- **Integration Branch:** `v2` (branched off `issue16-implement-teacher-api`).
- **Feature Branches:** Every feature MUST be implemented on its own dedicated branch cut from `v2` (e.g., `git checkout -b feat/v2-teams-channel v2`), reviewed/tested, and merged back into `v2` (`git checkout v2 && git merge --no-ff feat/v2-...`) before moving to downstream dependent features.
- **Mandatory README Policy (All 15 Branches):** Every feature branch MUST update [README.md](file:///d:/University/sem5/UniTrack/README.md) with:
  1. New/updated SQLAlchemy ORM models under **Data Models**.
  2. New/updated REST & WebSocket endpoints and payload/event examples under **API Contracts**.
  3. Any new environment variables under **Environment Variables**.
  4. Any UI/navigation changes under **Student Dashboard Flow / Teacher Dashboard Flow**.
  5. Updated **AI Development Directives & UI/UX Guidelines** (specifically documenting that the frontend uses modular `.css` files with the Clean Light Blue design tokens rather than Tailwind CSS, and that v2 introduces WebSockets, browser notifications, local file uploads, and interactive in-class tools).

---

## 2. Recommended Implementation Order (Dependency-Driven)

Implement features sequentially along these 5 waves so every branch cleanly builds on shared infrastructure without merge conflicts or rework:

| Order | Feature Branch | Plan File | Primary Upstream Dependencies | Consumed By (Downstream) |
| --- | --- | --- | --- | --- |
| **01** | `feat/v2-teams-channel` | [01_teams_channel_code.md](01_teams_channel_code.md) | `issue16` baseline | `#05` Broadcasts, `#06` Peer Notes, `#14` Office Hours |
| **02** | `feat/v2-free-classroom-finder` | [02_free_classroom_finder.md](02_free_classroom_finder.md) | `scraper.py` + `legenda.html` | `#03` Commute (fixes Cantemir coords), `#05` Broadcasts (room move), `#13` Exams, `#14` Office Hours |
| **03** | `feat/v2-commute-alerts` | [03_cross_campus_commute_alerts.md](03_cross_campus_commute_alerts.md) | `#02` (accurate building coords) | `#04`, `#05`, `#09`, `#14` (establishes `notificationService.ts`) |
| **04** | `feat/v2-faculty-news` | [04_faculty_news_feed.md](04_faculty_news_feed.md) | `#03` (`notificationService.ts`) | Standalone student/teacher news feed + background scheduler |
| **05** | `feat/v2-teacher-broadcasts` | [05_instant_teacher_broadcasts.md](05_instant_teacher_broadcasts.md) | `#01` Teams, `#02` Rooms, `#03` Notifications | `#09` Queue, `#10` Polls, `#11` Q&A (establishes `ws_manager.py` + `useWebSocket.ts`), `#15` `.ics` |
| **06** | `feat/v2-peer-notes` | [06_peer_note_resource_sharing.md](06_peer_note_resource_sharing.md) | `#01` Teams | `#09` Lab Demo Queue (establishes `backend/storage.py` local disk upload/download) |
| **07** | `feat/v2-bonus-points` | [07_bonus_points_activity_log.md](07_bonus_points_activity_log.md) | `StudentRoster` | `#08` Lab Matrix, `#10` Polls & Quizzes (establishes Student Subject Gradebook / Activity Score UI) |
| **08** | `feat/v2-lab-matrix` | [08_lab_milestone_matrix.md](08_lab_milestone_matrix.md) | `#07` Gradebook rollup | `#09` Lab Demo Queue (syncs queue grading directly into Lab 1..7 cells) |
| **09** | `feat/v2-lab-queue` | [09_lab_demo_grading_queue.md](09_lab_demo_grading_queue.md) | `#03` Notifs, `#05` WS, `#06` Uploads, `#08` Matrix | Visiting lab (`is_makeup_visit`) + live grading flow |
| **10** | `feat/v2-live-polls` | [10_live_polls_pop_quizzes.md](10_live_polls_pop_quizzes.md) | `#05` WS, `#07` Gradebook, `#09` Attendance helper | Feeds quiz points into Subject Activity Score |
| **11** | `feat/v2-anonymous-qa` | [11_anonymous_qa_wall.md](11_anonymous_qa_wall.md) | `#05` WS, `#06` Class Detail drawer, `#09` Attendance helper | Standalone live lecture Q&A |
| **12** | `feat/v2-elective-reviews` | [12_elective_reviews.md](12_elective_reviews.md) | `AttendanceRecord` (`Present` count) | Integrates into `StudentConfigForm` optional picker |
| **13** | `feat/v2-exam-tracker` | [13_exam_retake_tracker.md](13_exam_retake_tracker.md) | `#02` Room lookup | `#15` `.ics` Feed |
| **14** | `feat/v2-office-hours` | [14_office_hours_booking.md](14_office_hours_booking.md) | `#01` Teams, `#02` Rooms, `#03` Notifs, `#05` WS | `#15` `.ics` Feed |
| **15** | `feat/v2-ics-feed` | [15_live_calendar_ics_feed.md](15_live_calendar_ics_feed.md) | `#05` Broadcasts, `#13` Exams, `#14` Office Hours | Complete unified calendar sync (no lab swaps) |

```mermaid
flowchart TD
    F01["01 Teams Code"] --> F05["05 Broadcasts + WS"]
    F01 --> F06["06 Peer Notes + Disk Storage"]
    F01 --> F14["14 Office Hours"]
    F02["02 Free Classrooms + Coords Fix"] --> F03["03 Commute + Notifications"]
    F02 --> F05
    F02 --> F13["13 Exam Tracker"]
    F02 --> F14
    F03 --> F04["04 Faculty News"]
    F03 --> F05
    F03 --> F09["09 Lab Queue"]
    F05 --> F09
    F05 --> F10["10 Polls & Quizzes"]
    F05 --> F11["11 Anonymous Q&A"]
    F06 --> F11
    F09 --> F10
    F09 --> F11
    F09 --> F12["12 Elective Reviews"]
    F03 --> F14
    F05 --> F14
    F05 --> F15["15 .ics Feed"]
    F06 --> F09
    F07["07 Bonus Points"] --> F08["08 Lab Matrix"]
    F07 --> F10
    F08 --> F09
    F13 --> F15
    F14 --> F15
```

---

## 3. Shared Technical Standards Across All Plans

### 3.1 Authentication (UUID Bearer + WebSocket)
- **REST Endpoints:** Continue using `get_current_user_id` (`Authorization: Bearer <uuid>`) and `get_current_teacher` in [backend/main.py](file:///d:/University/sem5/UniTrack/backend/main.py). Keep `John Doe` (student) and `Grigoreta Cojocar` (teacher) intact in `POST /api/seed`; add an idempotent `seed_v2_demo_data(db)` that inserts only v2 demo rows, with fixed UUIDv5 IDs. It runs only when `POST /api/seed?demo_v2=true` is passed or `SEED_V2_DEMO=1` is set. Plain `POST /api/seed` keeps its current behavior and never scrapes room pages (Plan 02), so `test_student_api.py`, `test_teacher_api.py` and `test_scraper.py` stay deterministic and fast. Tests never set `SEED_V2_DEMO`, and they set `SCRAPE_ALL_ROOM_TIMETABLES=0` and `NEWS_REFRESH_MINUTES=0`.
- **WebSocket Authentication:** Introduced in **Plan 05**:
  - Client opens `ws(s)://host/ws/session/{class_id}?token=<uuid>` or `ws(s)://host/ws/user?token=<uuid>`.
  - Server also supports an optional fallback: if `token` query param is omitted, accept the socket temporarily and require the first JSON frame `{"type": "auth", "token": "<uuid>"}` within 5 seconds before subscribing; close with code `4001` if invalid/missing.
  - [frontend/vite.config.ts](file:///d:/University/sem5/UniTrack/frontend/vite.config.ts) MUST proxy `'/ws'` -> `{ target: 'http://localhost:8000', ws: true, changeOrigin: true }`.

### 3.2 Consolidated Attendance Eligibility Helper (`"Present"` Gating)
Introduced in **Plan 09** (and reused in **Plans 10 & 11**):
- Create helper `verify_student_present_in_session(db: Session, student: User, session_id: str) -> AttendanceRecord` in `backend/main.py`:
  1. Callers use `get_current_student` (§3.8). The helper also asserts `student.role == "student"`.
  2. Resolve sibling IDs with `get_sibling_session_ids()` (§3.7). The consolidated type is `"Curs"` only.
  3. Find `AttendanceRecord` for `(student.id, class_session_id IN target_ids)`.
  4. Reject with HTTP `403` (`"You must be Present in this class to use in-class tools"`) if no record exists, or if `record.override == False` and (`record.status != "Present"` or `now - ensure_utc(record.last_seen_at) > 120s`), or if `record.override == True` and `record.status != "Present"`.
  5. Visiting lab records (`is_makeup_visit == True`) count as `"Present"` ONLY for the specific visiting `class_session_id`, and ONLY when the caller passes `allow_makeup_visit=True`. That flag is set only by the Plan 09 lab queue. Polls (10), Q&A (11), and every home-schedule or attendance metric (including Plan 12 elective eligibility) pass `allow_makeup_visit=False` and filter with `AttendanceRecord.is_makeup_visit.is_(False)`.

### 3.3 Browser Notifications (`notificationService.ts`)
Introduced in **Plan 03** and reused in **Plans 04, 05, 09, 14**:
- Uses standard Web Notifications API (`window.Notification.requestPermission()`, `new Notification(title, { body, tag, icon })`) guarded by `typeof window !== 'undefined' && 'Notification' in window` so Node SSR tests (`npm test`) never throw.
- Always pairs browser notifications with an in-app toast banner queue (`NotificationBanner` / `ToastContext`) so users see alerts even if browser permission is `"denied"` or inside headless tests.
- Notification tags include the occurrence date (`...-YYYY-MM-DD`), so a recurring weekly class fires again next week instead of staying suppressed. Plan 03 defines the tag helper.

### 3.4 Local File Uploads (`backend/storage.py`)
Introduced in **Plan 06** and reused in **Plan 09**:
- Local directory configured via `UPLOAD_DIR` env var (default: `backend/uploads/`), added to `.gitignore` (`backend/uploads/`).
- Max upload size (`MAX_UPLOAD_MB=15` env var, strictly enforced streaming/bytes check) and the extension allowlist defined once in Plan 06 §2 (not repeated here).
- Stores files under UUID filenames (`{file_id}_{safe_basename}`), returning an authenticated download URL `/api/files/{file_id}` that verifies Bearer token & access permissions (using `FileResponse` + `Content-Disposition`). Access = the uploader, or a user who can view a resource that references the file. Header-less links use signed `?dl=` tokens (Plan 06 §2), never raw login UUIDs.

### 3.5 Frontend UI/UX Navigation & Design System (No Tailwind)
- Maintain existing modular `.css` architecture with **Clean Light Blue** tokens:
  - Canvas `#F8FAFC`, cards `#FFFFFF` (`border: 1px solid #e2e8f0; border-radius: 16px; box-shadow: 0 8px 24px rgb(15 23 42 / 7%)`), primary `#0EA5E9` / hover `#0284C7`, text `#1E293B` & `#64748B`, semantic tones `#059669` (`Present`/success), `#D97706` (warning/pending highlights), `#DC2626` / `#BE123C` (danger/`Left Early`). Strictly NO `dark:` selectors.
- **Keep Dashboards Organized with Top-Level Navigation Tabs (avoiding 15 stacked cards):**
  - **Student [DashboardPage.tsx](file:///d:/University/sem5/UniTrack/frontend/src/pages/DashboardPage.tsx):** Add a clean pill tab bar below `AppHeader`:
    1. `Today & Map` (Schedule + Teams chip + Broadcast banners + Commute Leave-Now card + Location Override + Leaflet Map)
    2. `In-Class Live` (Active session workspace: Lab Demo Queue, Live Polls/Quizzes, Anonymous Q&A Wall, Peer Notes drawer)
    3. `Campus` (Free Classroom Finder + Faculty News & Announcements)
    4. `Academics` (Subject Activity & Bonus Scores + Lab Milestones + Exams & Retakes + Elective Reviews)
    5. `Advising & Sync` (Office Hours Booking + `.ics` Live Calendar Subscription)
  - **Teacher [TeacherPage.tsx](file:///d:/University/sem5/UniTrack/frontend/src/pages/TeacherPage.tsx):**
    - Below the Schedule card, add a clean mode tab bar:
      1. `Live Roster & Tools` (Roster + Manual Override + Bonus Point quick-awards + Teams Code config + Broadcast modal + Lab Queue + Live Poll/Quiz launcher + Q&A moderation)
      2. `Course & Labs` (Lab Milestone Matrix Lab 1–Lab 7 + Peer Notes verification/upload + Continuous Score summary)
      3. `Planning & Calendar` (Exams & Retakes manager + Office Hours weekly slots/bookings + Free Classrooms lookup + Faculty News + `.ics` Feed)
  - Remember: **GPS attendance heartbeat (`useAttendanceHeartbeat`) MUST remain mounted at `DashboardPage` root**, NOT inside a conditional tab, so switching to Campus/News/Queue tabs never interrupts 60-second geolocation attendance tracking! The heartbeat window for delayed classes is defined in Plan 05 §4.3.

### 3.6 Real-Time Event Catalog (single source for `ws_manager.py` and `useWebSocket.ts`)
Every server push uses one envelope:
```json
{ "type": "<event type from the table>", "class_id": "<canonical class_session_id, or null>", "payload": { ... }, "timestamp": "2026-12-02T10:00:00Z" }
```
- `class_id` is always the **canonical** session ID from `canonical_session_id()` (§3.7), never a sibling ID.
- Channels: **session** events go to `session_sockets` for the canonical ID and every sibling. **user** events go only to `user_sockets[user_id]`.
- Control frames (not events): the client sends `{"type":"auth","token":"<uuid>"}` or `{"type":"ping"}`. The server replies `{"type":"pong"}`, or `{"type":"error","detail":"Unauthorized"}` followed by close code `4001`.
- Payloads may gain optional keys. Renaming a type or key means editing this table first.

| Event `type` | Channel | Emitted by | Payload keys |
| --- | --- | --- | --- |
| `broadcast.created` | session + user (each enrolled student) | 05 | `id`, `class_session_id`, `subject`, `category`, `message`, `apply_schedule_override`, `new_room`, `delay_minutes`, `is_cancelled` |
| `broadcast.deleted` | session + user | 05 | `id`, `class_session_id`, `reverted` (bool) |
| `queue.updated` | session | 09 | `grading_ticket_id` (or null), `waiting_count` |
| `queue.called` | user | 09 | `ticket_id`, `class_session_id`, `subject` |
| `bonus.awarded` | user | 07 | `entry_id`, `class_session_id`, `subject`, `class_type`, `points`, `reason`, `session_bonus_points`, `subject_activity_total` |
| `poll.opened` | session | 10 | `poll_id`, `mode`, `question`, `selection_mode`, `expires_at`, `options` (`id`, `text`; never `is_correct` while open) |
| `poll.tally` | session | 10 | `poll_id`, `total_responses`, `options` (`id`, `count`, `percentage`) |
| `poll.closed` | session | 10 | `poll_id`, `closed_at`, `options` (`id`, `text`, `is_correct`) |
| `qa.created` | session | 11 | `id`, `body`, `upvote_count`, `created_at` (anonymous fields only) |
| `qa.upvoted` | session | 11 | `question_id`, `upvote_count` |
| `qa.updated` | session | 11 | `question_id`, `is_answered`, `is_pinned`, `is_hidden`, `teacher_reply` |
| `office_hours.updated` | user (teacher and student) | 14 | `booking_id`, `action` (`booked` or `cancelled`), `slot_start`, `counterpart_name` |

### 3.7 Session & Lecture Resolver (`backend/session_groups.py`, new module)
A separate module, not `utils.py`, because it needs the ORM models and would otherwise create an import cycle.
- The consolidated type is exactly `"Curs"`, the value stored in `ClassSession.class_type`. The aliases `"course"` and `"lecture"` from earlier drafts are removed.
- `get_sibling_session_ids(db, session) -> list[str]`: returns `[session.id]` unless `class_type == "Curs"`. For `Curs`, it returns every `ClassSession` with the same subject (case-insensitive), `class_type == "Curs"`, the same UTC `start_time` and `end_time` (via `ensure_utc`), and the same frequency if the model stores one. The list is sorted and always contains `session.id`.
- `canonical_session_id(db, session) -> str`: `min(get_sibling_session_ids(...))`.
- **Write paths** store `canonical_session_id` in `class_session_id` (broadcasts, polls, Q&A, resources, bonus entries, queue tickets). WebSocket `class_id` uses the canonical ID.
- **Read and membership paths** expand with `get_sibling_session_ids()` and check the student against each sibling with `_student_matches_session`. Each subgroup therefore sees the lecture, and only its own students are admitted.
- `get_teacher_roster` already has sibling logic. Move it onto this helper when Plan 05 lands (first consumer), with its existing tests unchanged.

### 3.8 Auth, Ownership & Error Contracts
- `get_current_user_id` (existing): any authenticated caller. Use it for read endpoints that serve both roles.
- `get_current_teacher` (existing): teacher-only routes. Session-scoped teacher actions also require `_is_teacher_assigned_to_class`.
- `get_current_student` (**new**, `backend/main.py`): depends on `get_current_user_id`, returns the `User`, or raises `403 "Only students can access this resource"`. Use it for every student action: visiting check-in, queue join, polls respond, Q&A post and upvote, elective review submit, office-hour booking, retake pins.
- Error shape stays FastAPI's `detail`. Plain rejections use a string. Geofence rejections use a structured object with `403`: `{"detail": "...", "distance_meters": <int>, "radius_meters": <float>}`. A rejected check-in never writes an `AttendanceRecord`.
- Today's `POST /api/student/checkin` never returns an error for distance; it records `Left Early`. Visiting check-in (09) is stricter on purpose and returns the structured `403`.
- Status codes: 401 missing or malformed Bearer; 403 wrong role, not assigned, not `Present`, outside geofence; 404 unknown resource; 409 conflicts (duplicate queue ticket, double booking, closed poll); 422 validation; 413/415 uploads.

### 3.9 Schema Migrations & Environment
- `ensure_v2_schema_columns(engine)` (in `database.py`, run at startup) is idempotent and uses `PRAGMA table_info` on SQLite. New tables come from `create_all`. Column registry:

| Table.column | Added by |
| --- | --- |
| `users.calendar_token` | 15 |
| `attendance_records.is_makeup_visit` | 09 |
| `lab_checkpoint_grades.manual_penalty` | 08 |
| `lab_checkpoint_grades.penalty_source` | 08 |
| `session_broadcasts.is_deleted` | 05 |

- Environment variables:
  - `UPLOAD_DIR`, `MAX_UPLOAD_MB` (06).
  - `UNITRACK_HMAC_SECRET` (06 signed tokens, 10 poll vote hashes, 11 Q&A digests). If unset, the server generates one on first start and stores it in `backend/.secret_key`, which is gitignored, so hashes and tokens survive restarts. Required in production.
  - `NEWS_REFRESH_MINUTES` (04; `0` disables). `SCRAPE_ALL_ROOM_TIMETABLES` (02; default `1`, tests set `0`). `SEED_V2_DEMO` (§3.1).
  - `GOOGLE_MAPS_API_KEY`, `COMMUTE_BUFFER_MINUTES` (03). `ELECTIVE_REVIEW_MIN_ATTENDANCE` (12, default `3`). `PUBLIC_API_BASE_URL` (15, optional). `CAMPUS_TIMEZONE` (existing).

### 3.10 Shared Code Quality & Testing Rules
- Preserve existing student (`test_student_api.py`), teacher (`test_teacher_api.py`), utils (`test_utils.py`), and frontend (`tests/*.test.mjs`) behavior cleanly on every branch.
- Always run both suites + `npm --prefix frontend run build` + `npm --prefix frontend run lint` before merging each feature branch into `v2`.
