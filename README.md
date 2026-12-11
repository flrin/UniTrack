# How to run the project

### Frontend

```Shell
cd frontend
npm install --legacy-peer-deps  # Required to bypass a strict TypeScript version mismatch
npm run dev
```

* Vite dev server proxies `/api/*` requests to `http://localhost:8000` (configured in `frontend/vite.config.ts`).
* Run frontend tests and production build:
  ```Shell
  cd frontend
  npm test
  npm run build
  ```

### Mobile apps (Capacitor)

The student app is the frontend build wrapped in Capacitor (`mobile/`, with `mobile/android` and `mobile/ios`). Teacher views stay on the web.

```Shell
cd mobile
npm install
$env:UNITRACK_API_URL = "https://your-api.example.org"   # Windows PowerShell
npm run sync        # builds the frontend with VITE_API_BASE_URL set, then runs `cap sync`
npm run open:android
```

* Android emulator against a local backend: set `UNITRACK_API_URL=http://10.0.2.2:8000` and `UNITRACK_ALLOW_HTTP=1`. Plain HTTP is accepted only with that flag, and the debug build allows cleartext traffic. Release builds never do.
* iOS needs macOS for CocoaPods and `xcodebuild`. On Windows, use the `iOS build` workflow (`.github/workflows/ios-build.yml`), which builds for the simulator on a macOS runner. Open `mobile/ios/App/App.xcworkspace` on a Mac to run it.
* Sign-in opens Microsoft in the system browser and returns through `com.unitrack.student://auth/callback` (Android intent filter, iOS `CFBundleURLTypes`). Microsoft cannot redirect to `10.0.2.2`, so testing the apps against Microsoft sign-in needs a public HTTPS API URL. Register that callback URL in Entra, and set `UNITRACK_ENTRA_REDIRECT_URI` to match.
* Background attendance uses `@transistorsoft/capacitor-background-geolocation`. It is free for development. Release builds need a Transistorsoft licence.

### Backend

```Shell
cd backend
python -m venv venv
venv\Scripts\activate  # On Linux/macOS: source venv/bin/activate
pip install -r requirements.txt
fastapi dev main.py
```

#### Seeding & Ingestion Pipeline

The backend features an automated scraping and ingestion pipeline (`scraper.py`) that parses faculty schedules, classroom locations, and optional course PDFs, expands weekly occurrences across the semester in campus local time, and seeds the database with student, teacher, and class session records.

- **CLI execution:**
  ```Shell
  cd backend
  python scraper.py
  ```
- **API endpoints:**
  - `POST /api/seed`: Trigger initial scraping & database seeding on demand (creates default `John Doe` student and `Grigoreta Cojocar` teacher accounts if absent).
  - `POST /api/schedule/refresh`: Refresh schedules and classrooms for all active specialization/year codes while preserving existing student attendance records.

#### Running Backend Tests

```Shell
cd backend
python -m unittest test_utils.py test_student_api.py
python -m unittest test_scraper.py  # Hits live UBB schedule/room pages; use a test DATABASE_URL to avoid resetting unitrack.db
```

#### Environment Variables

| Variable | Description | Default |
| --- | --- | --- |
| `DATABASE_URL` | SQLAlchemy database connection string | `sqlite:///./unitrack.db` |
| `ACADEMIC_YEAR` | Optional override for the academic start year (`Oct–Dec`: current year; `Jan–Jun`: `current year - 1`) | Derived from current campus date |
| `ACADEMIC_SEMESTER` | Optional semester override (`1` or `2`; `Oct–Jan` → `1`, `Feb–Jun` → `2`, `Jul–Sep` → non-academic) | Derived from current campus month |
| `SEMESTER_WEEKS` | Number of teaching weeks generated during scraping/seeding | `14` |
| `CAMPUS_TIMEZONE` | IANA timezone used to convert timetable hours to UTC and format local times | `Europe/Bucharest` |
| `UBB_ORAR_BASE_URL` | Optional full override for `https://www.cs.ubbcluj.ro/files/orar/{year}-{semester}` | Derived from `ACADEMIC_YEAR` & `ACADEMIC_SEMESTER` |
| `STUDENT_SCHEDULE_BASE_URL` | Optional override for the tabular schedules directory | `{UBB_ORAR_BASE_URL}/tabelar` |
| `GOOGLE_MAPS_API_KEY` | Optional API key for Google Maps Geocoding API (`GOOGLE_GEOCODING_API_KEY` / `GOOGLE_API_KEY` also accepted; falls back to campus coordinates if unset). Also enables Distance Matrix travel times (walking and transit) for commute alerts; without it commute alerts use a heuristic | *None* (uses campus-building fallback logic) |
| `SCRAPE_ALL_ROOM_TIMETABLES` | Set to `0` to skip per-room timetable scraping during `POST /api/schedule/refresh` and `POST /api/rooms/sync` (tests set `0`) | `1` |
| `COMMUTE_BUFFER_MINUTES` | Extra minutes added to each commute's travel time when computing `leave_by_time` in `GET /api/student/commutes` (the `buffer_minutes` query parameter overrides it, 0–60) | `5` |
| `PUBLIC_API_BASE_URL` | Optional public origin of the API, used to build the copyable `.ics` feed URL and its `webcal://` twin (feature 15). Without it, the request's own base URL is used | *None* (the request's base URL) |
| `NEWS_REFRESH_MINUTES` | Background refresh interval for faculty announcements from cs.ubbcluj.ro. The job runs once at startup and then on this interval; `0` disables it (`POST /api/news/refresh` still works; tests set `0`) | `120` |
| `UPLOAD_DIR` | Folder for uploaded class materials. It is created on first use and is git-ignored (`backend/uploads/`). | `backend/uploads` |
| `MAX_UPLOAD_MB` | Largest accepted upload in megabytes. Bigger files get `413`. | `15` |
| `UNITRACK_HMAC_SECRET` | Key that signs the 5-minute download links and the keyed digests for poll voters and Q&A upvotes. Set it in any shared deployment. Changing it makes the server forget who has voted on open polls and questions. Without it a random key is used, and links stop working after a restart. | none |
| `ELECTIVE_REVIEW_MIN_ATTENDANCE` | Regular `Present` classes in an optional course that verify a student for a review. Visiting-lab check-ins do not count. At least 1. | 7 |
| `VITE_API_BASE_URL` | Optional frontend API origin override (leave unset to use same-origin `/api` + Vite proxy) | `""` (same origin) |
| `UNITRACK_CORS_ORIGINS` | Extra comma-separated origins allowed to call the API from a browser or app WebView (for example `http://192.168.1.20:5173`). `capacitor://localhost`, `https://localhost`, `http://localhost:5173` and `http://127.0.0.1:5173` are always allowed | *None* (the built-in origins only) |
| `UNITRACK_ENTRA_TENANT_ID` | Directory (tenant) ID of UBB's Microsoft 365 tenant, or of a test tenant. Required for sign-in; without it `/api/auth/entra/login` answers 503 | *None* |
| `UNITRACK_ENTRA_CLIENT_ID` | Application (client) ID of the app registration. Required for sign-in | *None* |
| `UNITRACK_ENTRA_CLIENT_SECRET` | Client secret of the app registration. Secret: keep it in the environment, never in the repository | *None* |
| `UNITRACK_ENTRA_REDIRECT_URI` | The callback URL registered in Entra. It must match the registration exactly, for example `https://api.example.org/api/auth/entra/callback` | `http://localhost:8000/api/auth/entra/callback` |
| `UNITRACK_ENTRA_REQUIRE_MFA` | Refuse sign-ins whose ID token has no `mfa` method. Set `0` only for a test tenant without MFA | `1` |
| `UNITRACK_LOGIN_RETURN_URLS` | Comma-separated exact URLs the browser may be sent back to after sign-in (the web callback page, and `com.unitrack.student://auth/callback` for the apps). Other addresses are refused | `http://localhost:5173/auth/callback`, `http://127.0.0.1:5173/auth/callback`, `com.unitrack.student://auth/callback` |
| `UNITRACK_SESSION_SECRET` | HMAC key that signs session tokens. Generate one with `python -c "import secrets; print(secrets.token_urlsafe(48))"`. Without it a random key is used and every session ends on restart | *None* |
| `UNITRACK_SESSION_HOURS` | Session lifetime. The native background tracker sends the session token with each check-in, so the apps need a long lifetime (720 is about a month). Sessions end early on logout | `24` |

# PROJECT CONTEXT
**Read this entire document before generating code. Do not hallucinate API endpoints, data models, or tech stack choices. Stick strictly to the architecture, schemas, and contracts defined below.**

## Project Overview
A role-based web application for automated university attendance using HTML5 Geolocation. 
*   **Data Sourcing:** The backend scrapes static university HTML schedules dynamically by academic year, semester, and specialization/year code, and extracts optional courses from PDFs linked on the faculty website.
*   **Sign-in:** Students and teachers sign in with their UBB Microsoft 365 account (Microsoft Entra ID, OpenID Connect with PKCE). `@stud.ubbcluj.ro` accounts are students and `@ubbcluj.ro` accounts are teachers. The tenant enforces MFA, and the backend checks the `mfa` claim as well. The first sign-in asks for the account's login ID once to link the Microsoft account to the user record. After that, the Microsoft account is the only way in. The API issues a signed session (`Authorization: Bearer <session>`), which logout revokes. A raw user UUID is no longer accepted.
*   **Student Configuration:** After sign-in, students enter a 3- or 4-digit base group (e.g., `933` or `1021`) + semi-group (`1` or `2`), and pick from optional courses loaded dynamically from the backend once a valid group is entered.
*   **Tracking Architecture:** We use an **autonomous 60-second Heartbeat strategy** via browser GPS, sharing each GPS fix with the dashboard map while a class window is active. 
*   **Known Constraint:** On the web, iOS/Android kill background JS execution, so students must keep the tab open and the screen awake. The native student app (`mobile/`) is the exception: during a class window it uses native background location to post check-ins while the phone is locked. That needs the "Always" location permission, and tracking stops when no class is active. Store review justification: location is read only to confirm attendance in a scheduled class.
*   **Timeline:** 14-day sprint. Speed, simplicity, and strict separation of concerns are mandatory.

## Tech Stack
*   **Frontend:** React, TypeScript, Vite, ESLint.
*   **Mapping:** Leaflet.js (`react-leaflet`), OpenStreetMap tiles.
*   **Backend:** FastAPI (Python), `uvicorn`, SQLAlchemy (SQLite default), Pydantic.
*   **Scraping & Parsing:** `BeautifulSoup4` and `httpx` for HTML parsing, `pypdf` for parsing optional course PDFs, Google Maps Geocoding API (with campus building fallbacks).
*   **Database Math:** Haversine formula on the backend to validate distances.
*   **Real-time:** FastAPI WebSockets (`/ws/user`, `/ws/session/{class_id}`) served by one shared hub. The Vite dev server proxies `/ws` with `ws: true`. Clients reconnect with backoff.
*   **File storage:** Local disk under `UPLOAD_DIR`, written by `backend/storage.py`, with multipart uploads (`python-multipart`). Downloads use HMAC-signed grants that last 5 minutes (`backend/signed_urls.py`).

## Project Structure
```text
/
├── frontend/
│   ├── package.json
│   ├── vite.config.ts       # Vite config + /api proxy to http://localhost:8000
│   ├── tests/               # Node test suite (npm test) using Vite SSR loader
│   └── src/
│       ├── components/      # AppHeader, MapView, ScheduleList, StudentConfigForm, StudentRoster, WarningBanner
│       ├── hooks/           # useAttendanceHeartbeat, useNow, useRosterPolling
│       ├── pages/           # DashboardPage
│       ├── services/        # apiClient, studentService, checkInService, heartbeatService, geolocationService, teacherService
│       ├── types/
│       └── utils/           # classTime
│
└── backend/
    ├── requirements.txt
    ├── database.py          # SQLAlchemy engine, session management, and Base
    ├── models.py            # SQLAlchemy ORM models (User, ClassSession, AttendanceRecord)
    ├── room_availability.py # Free-room computation from weekly room templates (feature 02)
    ├── calendar_feed.py     # RFC 5545 serializer for the live .ics feed (feature 15)
    ├── schemas.py           # Pydantic request/response schemas
    ├── utils.py             # Haversine distance, group parsing, academic calendar & dynamic URL builders
    ├── scraper.py           # On-demand & full-semester HTML/PDF parsing, geocoding, and seeding
    ├── test_utils.py        # Unit tests for distance, group decoding, academic calendar, and URLs
    ├── test_student_api.py  # Unit tests for student config, optionals, schedule, and check-in APIs
    ├── test_scraper.py      # Scraper and seeding test suite
    └── main.py              # FastAPI application and route definitions
```

## Scraping Targets & Ingestion Pipeline

The `scraper.py` pipeline handles base schedules, room mappings, optional (elective) courses, timezone-aware multi-week expansion, and database seeding:

* **Group Code Logic:** Supports both 1-digit (`1`–`9`) and 2-digit (`10`, `13`–`16`) UBB specialization codes by parsing from the right (`base_group[:-2]` for specialization, `base_group[-2]` for year digit):
  * 1-digit: `1`→`M`, `2`→`I`, `3`→`MI`, `4`→`MM`, `5`→`IM`, `6`→`MIM`, `7`→`IG`, `8`→`MIE`, `9`→`IE` (e.g., `933/1` → `IE3`).
  * 2-digit: `10`→`IA`, `13`→`II`, `14`→`IIM`, `15`→`MIDS`, `16`→`MIMDS` (e.g., `1631/1` → `MIMDS3`).
* **Student Schedules (Dynamic per Specialization/Year):** `https://www.cs.ubbcluj.ro/files/orar/{year}-{semester}/tabelar/{year_code}.html` (e.g., `.../2026-1/tabelar/IE3.html`, `.../2026-1/tabelar/MIMDS3.html`).
  * Contains HTML tables grouped by `<h1>Grupa ...</h1>` headers extracting subgroup (`933/1`, `1631/1`), base group (`933`, `1631`), and year-wide (`IE3`, `MIMDS3`) classes.
  * When a student queries `/api/student/optionals?group=...`, saves `/api/student/config`, or fetches `/api/student/schedule`, `ensure_year_code_loaded` scrapes and caches that `year_code` on demand if not yet present in the database.
* **Teacher Schedules:** `https://www.cs.ubbcluj.ro/files/orar/{year}-{semester}/cadre/{teacher_code}.html` (default `mogr1.html`).
  * Data is housed in a table with columns: Ziua, Orele, Frecventa, Sala, Anul, Formatia, Tipul, Disciplina.
* **Classroom Locations & Geocoding:** `https://www.cs.ubbcluj.ro/files/orar/{year}-{semester}/sali/legenda.html`
  * HTML table mapping the shortcode `Sala` to the physical `Localizarea`.
  * Geocodes addresses primarily via the Google Maps Geocoding API if `GOOGLE_MAPS_API_KEY` is configured, with built-in fallbacks for known UBB buildings (Cantemir, FSEGA, Mathematica, NTT Data, etc.; the Cantemir fallback is `46.7729, 23.6213`, str. Teodor Mihali nr. 56).
* **Room Timetables (feature 02):** `https://www.cs.ubbcluj.ro/files/orar/{year}-{semester}/sali/{room}.html`, one page per physical room. Codes containing `/` (e.g. `2/I`) try `%2F` first and `_` second. Tables are read by header name (Ziua, Orele, Frecventa, Anul/Formatia, Tipul, Disciplina, Cadrul didactic). Runs only from `POST /api/schedule/refresh` and `POST /api/rooms/sync`, never from `POST /api/seed`. A room whose page returns 404 on both filenames is listed in `rooms_skipped` and loses its slots; other failures keep the room's existing slots.
  * Teaching weeks count from the Monday of the week containing October 1 (semester 1) or 1 February (semester 2, an assumption to verify against UBB's calendar). Break weeks are not modelled yet.
* **Faculty News (feature 04):** `https://www.cs.ubbcluj.ro/anunturi/`, `/anunturi/anunturi-studenti/` (RO), and `/news-announcements/` (EN), plus the `/anunturi/feed/` and `/news-announcements/feed/` RSS feeds when they exist (a 404 there is skipped silently). Listing pages are read as WordPress archives (`article` elements with a title link, `time[datetime]`, and an excerpt), then sidebar notices under "Informații utile", "Anunțuri recente", or "Recent Posts" (matched accent-insensitively). Each item is classified by keyword into `Scholarships`, `Internships`, `Tuition/Admin`, `Schedule/Exams`, or `General`, and deduplicated by canonical URL (scheme and host lowercased, query, fragment, and trailing slash removed).
  * Runs from the background job and `POST /api/news/refresh`, never from `POST /api/seed`. Only a failure of every required source is an error (`502`). A single failed source is listed in `failed_sources`.
  * **Unverified layout:** the UBB host was unreachable from the development sandbox, so the parsers are tested against fixtures modelled on the WordPress archive and sidebar patterns. Check them against the live pages when network access is available.
* **Optional Courses (Electives):** `https://www.cs.ubbcluj.ro/lista-cursurilor-optionale-alese-pentru-anul-universitar-{year}-{year + 1}/`
  * Navigates `<td class="lyf_td_filename">` links, downloads undergraduate elective PDFs in memory with `pypdf`, and marks matching `ClassSession` rows with `is_optional = True`.
* **Academic Calendar, Multi-Week Expansion & Time Normalization:**
  * `Oct–Jan` maps to Semester `1`, `Feb–Jun` maps to Semester `2`, and `Jul–Sep` is treated as a non-academic break (`resolve_semester` returns `None`, skipping automatic scraping unless `ACADEMIC_SEMESTER` is set).
  * Romanian days (`Luni`, `Marți`, etc.) and hours (e.g., `10-12`) are interpreted in `CAMPUS_TIMEZONE` (`Europe/Bucharest`, handling EET/EEST DST) and converted to UTC datetimes for storage, while `time` display strings are formatted in campus local time.
  * `assemble_class_sessions` expands timetable entries across `SEMESTER_WEEKS` (default `14`) teaching weeks anchored to Week 1 (Monday containing October 1), honoring `frequency` (`"sapt. 1"` odd weeks, `"sapt. 2"` even weeks, `""` weekly).
* **Deterministic Session IDs & Data Preservation:**
  * Generates deterministic UUIDv5 identifiers per weekly occurrence (`subject:start_time:formatia:room`), deduplicating identical lecture entries.
  * `refresh_schedule` refreshes all active `year_code`s, upserts sessions without touching `User` or `AttendanceRecord` data, and prunes obsolete `ClassSession` rows that have no linked `AttendanceRecord`.

## Data Models (Source of Truth)

Do not invent fields. Use these exact structures for database rows and frontend TypeScript interfaces.

**User**

```json
{
  "id": "uuid",
  "name": "John Doe",
  "role": "student", 
  "group": "933/1",       // Includes semi-group (e.g., 933/1 or 933/2)
  "optionals": ["Cloud Computing", "Machine Learning"], // Array of chosen electives
  "calendar_token": "k3Jw_Qx9aPZ-...", // Secret .ics feed token, nullable until first use (feature 15). Never the login UUID; only the owner sees it
}
```

**ClassSession**

```json
{
  "id": "uuid",
  "subject": "Interactiunea om-calculator",
  "start_time": "2026-10-30T10:00:00Z",
  "end_time": "2026-10-30T12:00:00Z",
  "building_name": "Univ Dimitrie Cantemir, etaj 5",
  "target_lat": 46.7729,
  "target_lng": 23.6213,
  "radius_meters": 100,
  "required_group": "933/1",   // Can be base group ("933"), semi-group ("933/1"), or year ("IE3")
  "is_optional": false,
  "room": "DC508",             // Optional classroom shortcode
  "teacher_name": "Conf. COJOCAR Grigoreta",
  "frequency": "",             // "sapt. 1", "sapt. 2", or empty for weekly
  "class_type": "Laborator"    // "Curs", "Laborator", "Seminar"
}
```

**AttendanceRecord (Heartbeat Enabled)**

```json
{
  "id": "uuid",
  "user_id": "uuid",
  "class_session_id": "uuid",
  "status": "Pending", // "Pending" | "Present" | "Left Early"
  "check_in_time": "2026-10-30T10:05:00Z", 
  "last_seen_at": "2026-10-30T10:45:00Z", 
  "override": false 
}
```

`AttendanceRecord.is_makeup_visit` (feature 09) is `true` only for a visiting-lab check-in. Home schedule and attendance metrics ignore those rows. Existing databases gain the column at startup (`_add_missing_columns` in `backend/main.py`).

**LabQueueTicket (lab demo queue, one row per student visit to a queue)**

```json
{
  "id": "uuid",
  "class_session_id": "canonical lab id",
  "student_id": "uuid",
  "milestone_id": "uuid or null",
  "note": "Lab 2 make-up, binary search",
  "attachment_file_id": "uuid or null",
  "is_makeup_visit": false,
  "status": "waiting", // "waiting" | "grading" | "done" | "cancelled"
  "position_order": 3, // unique per lab, never renumbered; the shown position is a rank
  "deferred_count": 0,
  "joined_at": "2026-11-02T09:00:00Z",
  "called_at": null,
  "completed_at": null
}
```

**LivePoll (live poll or pop quiz, one row per poll; feature 10)**

```json
{
  "id": "uuid",
  "class_session_id": "canonical class id",
  "teacher_id": "uuid",
  "subject": "Baze de date",
  "class_type": "Laborator",
  "mode": "quiz", // "poll" (ungraded) | "quiz" (graded)
  "selection_mode": "single_choice", // "single_choice" | "multi_choice"
  "question": "Which are keys?",
  "is_anonymous": false, // always false for quizzes
  "partial_credit": false,
  "max_points": 1.0, // 0 for polls
  "status": "open", // "open" | "closed"
  "duration_seconds": 120, // null = closed manually
  "opened_at": "2026-12-03T09:00:00Z",
  "expires_at": "2026-12-03T09:02:00Z",
  "closed_at": null
}
```

**LivePollOption:** `{id, poll_id, order_index, text, is_correct}`. `is_correct` is never sent to students while the poll is open.

**QuizResponse (one row per voter per poll, unique on `poll_id` + `voter_hash`):** `{id, poll_id, class_session_id, user_id, voter_hash, selected_option_ids, is_correct, points_earned, max_points, submitted_at}`. `user_id` is `NULL` for anonymous polls. `is_correct` is `NULL` for polls. `voter_hash` is an HMAC (with the signing key) of the poll and student, so one student answers once even when anonymous.

**QAQuestion (anonymous Q&A wall question, feature 11)**

```json
{
  "id": "uuid",
  "class_session_id": "canonical class id",
  "subject": "Baze de date",
  "body": "What is a B-tree?",
  "upvote_count": 1, // the author's own upvote counts from the start
  "is_answered": false,
  "teacher_reply": null,
  "is_pinned": false,
  "is_hidden": false, // teacher moderation, a soft delete
  "created_at": "2026-12-03T09:00:00Z"
}
```

There is **no author column**. The table has no reference to `users`.

**QAUpvoteDigest (one row per upvote, unique on `question_id` + `voter_digest`):** `{id, question_id, voter_digest}`. `voter_digest` is the HMAC-SHA256 of `qa:{question_id}:{user_id}` with the signing key. Teachers and students never receive it.

**CompletedElective (verified completion of an optional course, feature 12; unique on `user_id` + `subject`)**

```json
{
  "id": "uuid",
  "user_id": "uuid",
  "subject": "Programare web", // canonical optional-course name
  "verification_method": "attendance", // "attendance" | "teacher"
  "verified_by_teacher_id": null,
  "academic_year_label": "2026-2027",
  "verified_at": "2026-12-03T09:00:00Z"
}
```

**ExamSession (exams, colocvii, and retakes, feature 13)**

```json
{
  "id": "uuid",
  "teacher_id": "uuid",
  "subject": "Baze de date",
  "exam_type": "Exam", // "Exam" | "Retake" | "Colocviu"
  "target_scope": "933", // "optional", "retake_pool", "933/1", "933", "931-932", or a year code such as "IE3"
  "start_time": "2026-12-10T07:00:00Z",
  "end_time": "2026-12-10T09:00:00Z", // always after start_time
  "primary_room": "DC508", // a Classroom.room_code
  "building_name": "Univ Dimitrie Cantemir",
  "seat_splits": [{"label": "931-932 (A-M)", "room": "C310"}, {"label": "933/1", "room": "DC508"}],
  "seat_split_note": "Bring your student card",
  "created_at": "2026-12-03T09:00:00Z"
}
```

**StudentPinnedRetake (a retake a student chose to follow, unique on `student_id` + `subject`):** `{id, student_id, subject, pinned_at}`. It never changes `User.group`.

**OfficeHourRule (weekly office-hours block, feature 14)**

```json
{
  "id": "uuid",
  "teacher_id": "uuid",
  "day_of_week": 3, // 0 = Monday .. 6 = Sunday, campus local
  "start_time_local": "14:00",
  "end_time_local": "15:00", // at least 15 minutes after the start
  "slot_minutes": 15,
  "location_type": "in_person", // "in_person" | "online"
  "room": "DC508",
  "building_name": "Univ Dimitrie Cantemir",
  "meeting_url": null, // the meeting link for online blocks
  "notes": "Thesis advising and OS/OOP questions",
  "is_active": true, // a paused block keeps its past bookings
  "created_at": "2026-12-03T09:00:00Z"
}
```

**OfficeHourBooking (one 15-minute consultation, feature 14)**

```json
{
  "id": "uuid",
  "rule_id": "uuid",
  "teacher_id": "uuid",
  "student_id": "uuid",
  "slot_start": "2030-01-03T12:00:00Z", // exact UTC start
  "slot_end": "2030-01-03T12:15:00Z",
  "location_type": "in_person",
  "location_detail": "DC508 (Univ Dimitrie Cantemir)",
  "agenda_note": "Thesis chapter 2 feedback", // 5 to 400 characters
  "status": "confirmed", // "confirmed" | "cancelled"
  "cancelled_by": null, // "student" | "teacher"
  "cancellation_reason": null,
  "created_at": "2026-12-03T09:00:00Z"
}
```

Two partial unique indexes, `uq_office_hour_teacher_slot` on (`teacher_id`, `slot_start`) and `uq_office_hour_student_slot` on (`student_id`, `slot_start`), both `WHERE status = 'confirmed'`, stop double bookings even when two requests race. A cancelled booking frees its slot.

**ElectiveReview (one per verified student per course, unique on `user_id` + `subject`):** `{id, user_id, subject, verification_badge, reviewer_year_code, workload_rating, project_heaviness, quality_rating, exam_format, would_recommend, comment, created_at, updated_at}`. `user_id` is for ownership and uniqueness only. It never appears in a public response. Ratings are 1 to 5. `exam_format` is one of Written, Oral, Project, Continuous, Mixed.

**TeamsChannel (MS Teams join code, one row per teacher, subject and scope)**

```json
{
  "id": "uuid",
  "teacher_id": "uuid",
  "subject": "Interactiunea om-calculator",
  "class_type": "",          // "" = any type; else "Curs" | "Laborator" | "Seminar"
  "required_group": "",      // "" = any group; else "933/1" or "933"
  "team_code": "x7k9p2q",    // Nullable when channel_url is set; at least one of the two is required
  "channel_url": "https://teams.microsoft.com/l/channel/...", // Nullable; must start with http:// or https://
  "note": "Use your @stud.ubbcluj.ro account", // Optional
  "updated_at": "2026-10-30T10:00:00Z"
}
```

Empty `class_type` and `required_group` are stored as `""` (not `NULL`) so the unique constraint `(teacher_id, subject, class_type, required_group)` holds on SQLite. The API returns them as `null`.

**Classroom (one row per physical room, from the legenda)**

```json
{
  "room_code": "DC508",
  "building_name": "Univ Dimitrie Cantemir, etaj 5",
  "building_group": "Dimitrie Cantemir", // Filter pill, see utils.BUILDING_GROUPS
  "target_lat": 46.7729,
  "target_lng": 23.6213,
  "is_excluded": false // true for virtual, catedra, online and Teams entries
}
```

**RoomOccupancySlot (weekly template, from `sali/{room}.html`)**

```json
{
  "id": "uuid",                // Deterministic UUIDv5 of room, year, semester, weekday, times, frequency, subject
  "room_code": "DC508",
  "academic_year": 2026,
  "semester": 1,
  "day_of_week": 0,           // 0 = Monday .. 6 = Sunday
  "start_minute": 600,        // 10:00 local
  "end_minute": 720,          // 12:00 local
  "frequency": "sapt. 1",     // "" every week, "sapt. 1" odd weeks, "sapt. 2" even weeks
  "subject": "Interactiunea om-calculator",
  "formatia": "933/1"
}
```

**TravelTimeCache (Google Distance Matrix result per ordered building pair)**

```json
{
  "id": "46.7729,23.6213->46.7732,23.6236", // "{origin_key}->{dest_key}"; keys are campus coordinates rounded to 4 decimals
  "origin_name": "Univ Dimitrie Cantemir, etaj 5",
  "dest_name": "Cladirea FSEGA",
  "distance_meters": 2120.0,
  "walking_minutes": 26,
  "bus_minutes": 16,
  "source": "google_distance_matrix",
  "updated_at": "2026-11-10T07:00:00Z"
}
```

Only Google results are cached, and entries older than 30 days are refreshed on the next request. Heuristic estimates are cheap and are recomputed on every request.

**FacultyAnnouncement (one row per announcement scraped from cs.ubbcluj.ro)**

```json
{
  "id": "sha256 hex of the canonical URL", // Link-less sidebar text falls back to sha256("sidebar:" + normalized title)
  "title": "Bursa Erasmus pentru semestrul 1",
  "summary": "Depunerea dosarelor se face pana pe 15 noiembrie.", // Nullable; plain text, at most 300 characters
  "url": "https://www.cs.ubbcluj.ro/anunturi/bursa-erasmus-2026/",
  "language": "ro", // "ro" | "en"
  "source_section": "main_ro", // "main_ro" | "students_ro" | "news_en" | "sidebar" | "rss"
  "category": "Scholarships", // "Scholarships" | "Internships" | "Tuition/Admin" | "Schedule/Exams" | "General"
  "published_at": "2026-11-02T07:30:00Z", // Nullable; sidebar notices carry no date
  "scraped_at": "2026-11-02T10:00:00Z" // First ingestion. Ordering falls back to this when published_at is null
}
```

**UserAnnouncementRead (read state per user and announcement, unique on `user_id` + `announcement_id`)**

```json
{
  "id": "uuid",
  "user_id": "uuid",
  "announcement_id": "sha256 hex",
  "read_at": "2026-11-02T10:05:00Z"
}
```

Both foreign keys use `ondelete="CASCADE"`. SQLite enforces that only when foreign-key enforcement is on.

**SessionBroadcast (one row per teacher broadcast; deletes are soft, so history is kept)**

```json
{
  "id": "uuid",
  "class_session_id": "canonical id: the lowest id among lecture siblings",
  "teacher_id": "uuid",
  "category": "room_change", // "general" | "room_change" | "delayed_start" | "cancelled"
  "message": "Laboratorul se muta in DC504.", // 1-500 characters, stripped
  "apply_schedule_override": true, // false = message only; the schedule is untouched
  "original_room": "DC508", // room the class had when the broadcast was sent
  "new_room": "DC504", // set only for an applied room change
  "delay_minutes": null, // 1-240, set only for an applied delayed start
  "is_cancelled": false, // true only for an applied cancellation
  "created_at": "2026-11-09T07:00:00Z",
  "is_deleted": false
}
```

Schedule effects are derived at read time, not written onto `ClassSession`. The effective room, delay, and cancellation come from the newest non-deleted applied broadcast of each kind for the class and its lecture siblings. Deleting a broadcast therefore reverts its effect with no repair step, and the scraped rows are never rewritten. A `general` notice never changes the schedule.

**StoredFile (an uploaded file on local disk; only `storage.py` touches the path)**

```json
{
  "id": "uuid",
  "uploader_id": "uuid",
  "original_filename": "Notite_curs.pdf", // Unsafe characters become "_"; the extension is kept
  "stored_filename": "{id}_Notite_curs.pdf", // Path under UPLOAD_DIR
  "content_type": "application/pdf",
  "size_bytes": 20480,
  "created_at": "2026-11-09T10:00:00Z"
}
```

**CourseResource (a teacher or student attachment on one class date)**

```json
{
  "id": "uuid",
  "class_session_id": "canonical lecture id",
  "subject": "Baze de date",
  "author_id": "uuid",
  "author_role": "student", // "teacher" | "student"
  "resource_type": "student_notes", // "slides" | "lab_sheet" | "student_notes" | "study_guide" | "link"
  "title": "Notite curs",
  "description": null,
  "stored_file_id": "uuid or null",
  "external_url": "https://... or null",
  "author_attended_session": true, // Snapshot: the author was Present on a sibling of this class when posting
  "is_teacher_verified": false, // Always true for teacher posts; a teacher sets it for student posts
  "verified_by_teacher_id": null,
  "is_pinned": false,
  "created_at": "2026-11-09T12:00:00Z"
}
```

Deleting a resource removes its `StoredFile` only when nothing else references the file. A `SET NULL` reference never deletes the file from disk.

**BonusPointEntry (append-only activity ledger; a mistake is voided, never deleted)**

```json
{
  "id": "uuid",
  "student_id": "uuid",
  "teacher_id": "uuid", // the awarding teacher
  "class_session_id": "canonical lecture id",
  "subject": "Baze de date",
  "class_type": "Curs", // "Curs" | "Seminar" | "Laborator" | "Other"
  "points": 0.25, // non-zero, between -100 and 100
  "reason": null, // required (non-empty) when points < 0
  "source_type": "manual",
  "is_voided": false,
  "created_at": "2026-11-09T12:00:00Z"
}
```

Totals sum only rows with `is_voided = false`, per subject and per class type, rounded to 4 decimals once at the end.

**LabMilestoneDefinition (one column of a teacher's lab matrix for a subject and group scope)**

```json
{
  "id": "uuid",
  "teacher_id": "uuid", // creator; the matrix itself is keyed by subject and group_scope
  "subject": "Baze de date",
  "group_scope": "933/1", // "933/1", "933", or a year code such as "IE3"
  "order_index": 1,
  "title": "Lab 1",
  "max_points": 10.0,
  "due_week": 2, // 1-based teaching week, or null
  "penalty_per_week": 1.0,
  "max_penalty": null // optional cap on the late penalty
}
```

**LabCheckpointGrade (one cell: a student's result on one milestone, unique per pair)**

```json
{
  "id": "uuid",
  "milestone_id": "uuid",
  "student_id": "uuid",
  "graded_by_teacher_id": "uuid or null",
  "class_session_id": "canonical id or null",
  "status": "completed", // "not_submitted" | "in_progress" | "completed" | "excused"
  "raw_score": 10.0,
  "submitted_week": 6,
  "weeks_late": 4, // max(0, submitted_week - due_week)
  "penalty_applied": 4.0,
  "penalty_waived": false,
  "manual_penalty": null,
  "penalty_source": "auto", // "auto" | "manual" | "waived"
  "final_score": 6.0, // max(0, raw_score - penalty), null until a raw score exists
  "feedback": "Clean code",
  "updated_at": "2026-11-09T12:00:00Z"
}
```

Penalty rule: the penalty is `0` when waived, the manual value when one is set, and otherwise `weeks_late × penalty_per_week` (capped by `max_penalty`). `backend/lab_matrix.py` holds the rule, and the frontend preview mirrors it.

## API Contracts

Frontend and Backend teams must adhere to these exact endpoints and payloads.

### 1. Student Configuration & Optional Courses Catalog

* **Endpoint:** `PUT /api/student/config`
* **Headers:** `Authorization: Bearer <token>`
* **Payload:** `{"group": "933/1", "optionals": ["Criptografie cu cheie publica"]}` (`group` must match `^\d{3,4}/\d+$`; triggers on-demand scraping for the group's `year_code` if not yet loaded)
* **Response (200 OK):** `{"message": "Configuration saved"}`

* **Optional Courses Catalog:**
  * **Endpoint:** `GET /api/student/optionals` (optional query param `?group=<base_or_full_group>`, e.g. `?group=933` or `?group=1631`)
  * **Backend Logic:** Triggers on-demand scraping for valid groups if missing, and returns distinct sorted `is_optional == True` course names.
  * **Response (200 OK):** `["Criptografie cu cheie publica", "DevOps: Automatizari in cloud"]`

### 2. Student Schedule

* **Endpoint:** `GET /api/student/schedule` (optional query params `date=YYYY-MM-DD` and `days=1..365`; frontend requests a 7-day rolling window starting today)
* **Headers:** `Authorization: Bearer <token>`
* **Backend Logic:** Triggers on-demand scraping for the student's `year_code` if missing, then strictly returns mandatory classes (`is_optional == False`) matching `semi_group`, `base_group`, or `year_code`, plus `is_optional == True` classes only when selected in `optionals` **and** matching the student's group/year (or `"optional"`).
* **Response (200 OK):**
```json
[
  {
    "class_id": "uuid",
    "subject": "Interactiunea om-calculator",
    "time": "10:00 AM - 12:00 PM",
    "building_name": "Univ Dimitrie Cantemir, etaj 5",
    "room": "DC504",
    "scheduled_room": "DC508",
    "class_type": "Laborator",
    "target_lat": 46.7730,
    "target_lng": 23.6215,
    "start_time": "2026-10-30T08:00:00Z",
    "end_time": "2026-10-30T10:00:00Z",
    "status": "Pending",
    "teams": null,
    "effective_start_time": "2026-10-30T08:15:00Z",
    "effective_end_time": "2026-10-30T10:15:00Z",
    "delay_minutes": 15,
    "is_cancelled": false,
    "latest_broadcast": null
  }
]
```

`teams` is the resolved Teams channel for the class (see [§7](#7-teams-channel-ms-teams-join-code)), or `null`.

`room`, `target_lat`, and `target_lng` are the effective values after broadcasts. `scheduled_room` is the timetable room. `effective_start_time` and `effective_end_time` add the broadcast delay; `start_time` and `end_time` stay on the timetable. `latest_broadcast` is the newest non-deleted broadcast for the class, or `null` (see [§11](#11-teacher-broadcasts--live-updates)).

### 3. Student Geolocation Heartbeat (Fired every 60s)

* **Endpoint:** `POST /api/student/checkin`
* **Headers:** `Authorization: Bearer <token>`
* **Payload:** `{"class_id": "uuid", "user_lat": 46.5745, "user_lng": 23.7840}`
* **Response (200 OK):** `{"status": "Present", "distance_meters": 18.4}` (`status` is `"Present"` within `radius_meters`, or `"Left Early"` when out of range; non-2xx responses are treated as request errors)

### 4. Teacher Schedule & Live Roster (Polled every 10s)

* **Teacher Classes Endpoint:** `GET /api/teacher/classes` (optional query params `date=YYYY-MM-DD` and `days=1..365`)
  * **Headers:** `Authorization: Bearer <token>`
  * **Backend Logic:** Scoped to the authenticated teacher (`role == "teacher"`). Matches classes where `ClassSession.teacher_name` corresponds to the teacher's name (accounting for academic titles such as `Conf.`, `Prof.`, etc.).
  * **Response (200 OK):**
    ```json
    [
      {
        "class_id": "uuid",
        "id": "uuid",
        "subject": "Interactiunea om-calculator",
        "group": "933/1",
        "required_group": "933/1",
        "time": "10:00 AM - 12:00 PM",
        "building_name": "Univ Dimitrie Cantemir, etaj 5",
        "room": "DC508",
        "class_type": "Laborator",
        "is_optional": false,
        "start_time": "2026-10-30T08:00:00Z",
        "end_time": "2026-10-30T10:00:00Z",
        "teams": null
      }
    ]
    ```

* **Live Roster Endpoint:** `GET /api/teacher/roster/{class_id}`
  * **Headers:** `Authorization: Bearer <token>`
  * **Backend Logic:** Scoped to the assigned teacher of the class session. Selects all students matching the class session (based on semi-group, base group, year code, or elective selections) and left-joins attendance records. Calculates `last_seen_seconds_ago` relative to current server time in UTC.
  * **Status Rules:**
    * Students without an attendance record return `"Pending"`.
    * If `override == true`: preserves the overridden status (e.g. `"Present"`) regardless of heartbeat staleness.
    * If `override == false`: records older than 120 seconds (`last_seen_seconds_ago > 120`) are reported as `"Left Early"`; records active within 120 seconds remain `"Present"`.
  * **Response (200 OK):**
    ```json
    [
      {
        "id": "uuid",
        "student_id": "uuid",
        "user_id": "uuid",
        "name": "John Doe",
        "group": "933/1",
        "status": "Present",
        "override": false,
        "last_seen_seconds_ago": 15
      }
    ]
    ```

### 5. Teacher Attendance Override

* **Endpoint:** `POST /api/teacher/override`
* **Headers:** `Authorization: Bearer <token>`
* **Payload:** `{"class_id": "uuid", "student_id": "uuid", "status": "Present"}` (also accepts `user_id` as an alias for `student_id`; `status` defaults to `"Present"`)
* **Backend Logic:** Allows a teacher to manually mark or override a student's attendance status (`"Present"`, `"Left Early"`, or `"Pending"`) for a specific class assigned to them. Upserts the student's `AttendanceRecord`, sets `status` to the chosen value, and sets `override = true`. This is a teacher-confirmed override:
  * Subsequent 60-second GPS heartbeats (`POST /api/student/checkin`) will **not** alter the status while `override` is active.
  * Live roster polling (`GET /api/teacher/roster/{class_id}`) will **not** reclassify the status as stale (`Left Early`).
* **Response (200 OK):** `{"message": "Attendance overridden"}`

### 6. Ingestion & Schedule Management

* **Seed Database:**
  * **Endpoint:** `POST /api/seed`
  * **Backend Logic:** Triggers the scraper and database seeding pipeline on demand. Seeds classrooms, 14-week sessions, and default test users (`John Doe`, group `933/1` student; `Grigoreta Cojocar` teacher). During `Jul–Sep` without `ACADEMIC_SEMESTER` set, returns `{"status": "skipped", "reason": "non-academic period (Jul-Sep)", ...}`.
  * **Response (200 OK):**
    ```json
    {
      "status": "success",
      "sessions_seeded": 1393,
      "users_seeded": 2,
      "rooms_mapped": 73,
      "sessions_created": 1393,
      "sessions_updated": 0,
      "sessions_deleted": 0,
      "total_sessions": 1393,
      "attendance_records_preserved": 0
    }
    ```

* **Refresh Schedule:**
  * **Endpoint:** `POST /api/schedule/refresh`
  * **Backend Logic:** Refreshes class sessions for all active specialization/year codes by re-scraping schedules and classrooms, upserting deterministic session IDs without destroying attendance records or users, and pruning obsolete unreferenced sessions.
  * **Response (200 OK):**
    ```json
    {
      "status": "success",
      "sessions_seeded": 1393,
      "users_seeded": 2,
      "rooms_mapped": 73,
      "sessions_created": 0,
      "sessions_updated": 1393,
      "sessions_deleted": 0,
      "total_sessions": 1393,
      "attendance_records_preserved": 12,
      "rooms_synced": 73,
      "rooms_skipped": ["2/I"]
    }
    ```

### 7. Teams Channel (MS Teams join code)

Teachers attach a Teams join code and/or channel link to a subject, optionally narrowed by class type and/or group. Students see the resolved channel on each schedule card.

* **Resolution per class (most specific wins):** Only channels whose teacher is assigned to the class (same teacher-name matching as the roster) are considered. Then the rank is: `class_type` + `required_group` (0) → `required_group` only, i.e. group override (1) → `class_type` only (2) → course-wide (3). A group override applies to every class type of that group. Ties break on row `id`.
* **`GET /api/teacher/teams`** (optional query `?subject=`)
  * **Headers:** `Authorization: Bearer <token>` (teacher only)
  * **Response (200 OK):** `[{"id": "uuid", "subject": "...", "class_type": null, "required_group": null, "team_code": "x7k9p2q", "channel_url": null, "note": null}]`, the caller's own channels sorted by subject, then specificity.
* **`PUT /api/teacher/teams`** (upsert on `(teacher, subject, class_type, required_group)`)
  * **Headers:** `Authorization: Bearer <token>` (teacher only)
  * **Payload:** `{"subject": "...", "class_type": null, "required_group": null, "team_code": "x7k9p2q", "channel_url": null, "note": null}`. `class_type` must be `Curs`, `Laborator`, `Seminar`, or `null`. At least one of `team_code` / `channel_url` is required (422 otherwise). `channel_url` must start with `http://` or `https://` (422 otherwise).
  * **Errors:** `403 "You do not teach this subject"` when the teacher is not assigned to the subject.
  * **Response (200 OK):** the saved channel (same shape as above).
* **`DELETE /api/teacher/teams/{channel_id}`**
  * **Headers:** `Authorization: Bearer <token>` (teacher only, owner only)
  * **Errors:** `404` unknown id; `403 "You can only remove your own Teams channels"`.
  * **Response (200 OK):** `{"message": "Teams channel removed"}`
* **`GET /api/student/teams`**
  * **Headers:** `Authorization: Bearer <token>` (student)
  * **Backend Logic:** Distinct channels resolved for the student's sessions, sorted by subject then id. Returns `[]` when the student has no group.
* **Embedded field:** `GET /api/student/schedule` and `GET /api/teacher/classes` add `teams` (summary or `null`) to each class. Resolution is cached per request, so the endpoints do not issue one lookup per class.

### 8. Free Classrooms (Free Classroom Finder)

Physical rooms with no class on the room timetable right now, on the campus clock. Built from the `RoomOccupancySlot` template for the current weekday and teaching-week parity. Excluded rooms (virtual, catedra, online, Teams) are never listed.

* **`GET /api/rooms/free`** (any authenticated user)
  * **Query params:** `building` (exact `building_group`), `include_soon` (`bool`, default `false`), `at` (ISO 8601 for previews; naive values are UTC), `lat` & `lng` (user position for distance), `sort_by` (`duration` | `distance`, default `duration`).
  * **Status rules:** a room whose current busy block ends within 15 minutes is `free_soon` and is returned only with `include_soon=true`. A room busy for longer is not listed.
  * **Ordering:** `free_now` before `free_soon`. Then the longest free window (`duration`), or the nearest room first with rooms lacking a distance last (`distance`).
  * **Labels:** `Free until HH:MM (X min)`, `Free for rest of day`, or `Free at HH:MM (in M min)` with ` · until HH:MM` when a later class follows.
  * **Response (200 OK):** `[{"room_code": "C310", "building_name": "Cladirea FSEGA", "building_group": "FSEGA", "target_lat": 46.7732, "target_lng": 23.6236, "status": "free_now", "status_label": "Free until 14:00 (95 min)", "free_until_time": "14:00", "free_for_minutes": 95, "free_in_minutes": null, "distance_meters": 120.4, "next_class_subject": "Baze de date"}]`
  * Returns `[]` outside teaching weeks (July–September, before the semester's first Monday, after week 14).
* **`GET /api/rooms/all`** (any authenticated user): `[{"room_code", "building_name", "building_group", "target_lat", "target_lng"}]`, non-excluded rooms ordered by building group, then code.
* **`POST /api/rooms/sync`** (teacher only): re-scrapes the room legend and room timetables without reseeding class sessions.
  * **Response (200 OK):** `{"status": "success", "rooms_synced": 73, "rooms_skipped": ["2/I"], "slots_written": 1200}`. Returns `{"status": "skipped", ...}` in July–September and `502` when UBB cannot be reached.

### 9. Commute Alerts (Leave-By Times)

Back-to-back classes in different buildings on one campus day, with the time to leave the current building. Sessions in virtual rooms or online (`virtual`, `nepreciz`, `online`, `teams` in the building or room name) are ignored.

* **Endpoint:** `GET /api/student/commutes`
* **Headers:** `Authorization: Bearer <token>` (student)
* **Query params:** `date` (`YYYY-MM-DD`, campus date, default today), `buffer_minutes` (`0`–`60`, default `COMMUTE_BUFFER_MINUTES`).
* **Pairing rules:** consecutive classes on the same campus day with a gap of 0 to 60 minutes. Buildings within 80 m of each other count as the same building and are skipped.
* **Travel time:** a `TravelTimeCache` hit, else Google Distance Matrix (walking and transit) when `GOOGLE_MAPS_API_KEY` is set, else a heuristic (walking: 1.30 × straight-line distance at 80 m/min; bus: 1.35 × distance at 300 m/min plus 6 minutes boarding). A Google error falls back to the heuristic without caching.
* **Recommendation:** walk when the distance is 600 m or less, or when walking is no slower than the bus; otherwise take the bus.
* **Leave-by:** `to_start_time − (recommended_minutes + buffer_minutes)`. `tight_connection` is `true` when the recommended travel time is longer than the gap.
* **Response (200 OK):** `[{"from_class_id": "...", "from_subject": "Analiza matematica", "from_building": "Univ Dimitrie Cantemir", "from_room": "DC504", "from_end_time": "2026-11-10T09:40:00Z", "to_class_id": "...", "to_subject": "Mathematica", "to_building": "Cladirea FSEGA", "to_room": "C310", "to_start_time": "2026-11-10T10:00:00Z", "to_lat": 46.7732, "to_lng": 23.6236, "gap_minutes": 20, "distance_meters": 2100, "walking_minutes": 26, "bus_minutes": 16, "recommended_mode": "bus", "recommended_minutes": 16, "buffer_minutes": 5, "leave_by_time": "2026-11-10T09:39:00Z", "tight_connection": false, "source": "heuristic"}]`
* `to_lat` and `to_lng` are the destination building coordinates, used for the **Open in Maps** link.

### 10. Faculty News

Announcements from cs.ubbcluj.ro with per-user read state. Every endpoint takes `Authorization: Bearer <uuid>`.

* **`GET /api/news`**
  * **Query params:** `category` (one of the five categories; anything else is `422`), `language` (`ro` | `en` | `all`, default `all`), `unread_only` (`bool`, default `false`), `limit` (`1`–`100`, default `30`), `offset` (default `0`).
  * **Ordering:** newest first by `published_at`, falling back to `scraped_at` when the date is missing.
  * **Response (200 OK):** `{"items": [{"id": "...", "title": "...", "summary": null, "url": "...", "language": "en", "source_section": "news_en", "category": "General", "published_at": null, "scraped_at": "2026-11-01T09:00:00Z", "is_read": false}], "unread_count": 3}`. `unread_count` covers every announcement and ignores the filters.
* **`POST /api/news/{announcement_id}/read`:** idempotent. Returns `404` for an unknown announcement or user. **Response:** `{"unread_count": 2}`.
* **`POST /api/news/read-all`:** marks every announcement read. **Response:** `{"unread_count": 0}`.
* **`POST /api/news/refresh`:** scrapes now. **Response (200 OK):** `{"created": 2, "total": 41, "failed_sources": []}`. Returns `502` only when every required source failed.
* **Background job:** started from FastAPI's `lifespan`. It runs at startup and then every `NEWS_REFRESH_MINUTES`. Failures are logged and the loop continues.

### 11. Teacher Broadcasts & Live Updates

* **`POST /api/teacher/broadcasts`** (teacher token, `201 Created`). Body: `{"class_id": "uuid", "category": "general | room_change | delayed_start | cancelled", "message": "1-500 characters", "apply_schedule_override": false, "new_room": "DC504", "delay_minutes": 15}`. Rules: `general` never changes the schedule. An applied `room_change` needs a `new_room` that exists in `Classroom` (otherwise `422`). An applied `delayed_start` needs `delay_minutes` from 1 to 240. A `cancelled` broadcast takes no room or delay. Lecture broadcasts are stored on the canonical id, so every subgroup receives them. Pushes `broadcast.created` to enrolled students and to the class channel. Returns `403` for a class the teacher is not assigned to and `404` for an unknown class.
* **`GET /api/teacher/broadcasts/{class_id}`:** active broadcasts for the class and its lecture siblings, newest first.
* **`DELETE /api/teacher/broadcasts/{broadcast_id}`:** soft delete. **Response:** `{"id": "uuid", "reverted": true}`. `reverted` is `true` when the effective room, delay, or cancellation changed. Pushes `broadcast.deleted`.
* **`GET /api/student/broadcasts`:** broadcasts from the last 7 days for every class in the student's schedule, newest first. Items include `teams` when a Teams channel resolves.
* **Effects on other endpoints:** `GET /api/student/schedule` and `GET /api/teacher/classes` return the effective room, times, `delay_minutes`, `is_cancelled`, `scheduled_room`, and `latest_broadcast`. Check-in returns `409` for a cancelled class. `GET /api/rooms/free` treats moved, delayed, and cancelled classes as busy in their new place and time.
* **`WS /ws/user`:** personal channel for any signed-in user. Auth: `?token=<uuid>`, or if there is no query token, a first text frame `{"type": "auth", "token": "<uuid>"}` within 5 seconds. Closes with `4001` for a missing or unknown token.
* **`WS /ws/session/{class_id}`:** class channel keyed by the canonical id. Same auth. A teacher must be assigned to the class and a student must match it, otherwise the socket closes with `4003`.
* **Envelope:** every server event is `{"type": "...", "class_id": "canonical id or null", "payload": {...}, "timestamp": "ISO-8601 UTC"}`. Events: `broadcast.created` (payload is a `BroadcastItem`), `broadcast.deleted` (payload `{id, class_session_id, reverted}`), `bonus.awarded` (see §13), `queue.updated` / `queue.called` (see §15), and `poll.opened` / `poll.tally` / `poll.closed` (see §16), and `qa.created` / `qa.upvoted` / `qa.updated` (see §17). A client can send `{"type": "ping"}` and gets `{"type": "pong"}` back. Non-JSON frames are ignored.
* **Client behaviour:** the dashboard opens `/ws/user` only. It reconnects after a drop with backoff of 1, 2, 4, 8, then 15 seconds, and pings every 25 seconds. It stops retrying on `4001` or `4003`.

### 12. Class Materials, Resource Library & File Downloads

* **`POST /api/files/upload`** (Bearer, multipart field `file`, `201`): stores the file and returns `{file_id, filename, content_type, size_bytes, download_url}`. `415` for a type outside the allowlist, `413` above `MAX_UPLOAD_MB`, `422` for an empty file.
* **`GET /api/files/{file_id}`:** streams the file. Auth is a Bearer header or `?dl=<grant>`. Only the uploader, or someone who can open a resource that references the file, gets access (`403` otherwise). PDFs and images open inline. Other types download as attachments. Responses carry `X-Content-Type-Options: nosniff`.
* **`POST /api/files/{file_id}/download-token`** (Bearer, same access check): returns `{"url": "/api/files/{file_id}?dl=<grant>"}`. A grant lasts 5 minutes and works only for that file and user. It is a download credential, not a login: a login UUID in `?dl=` is rejected.
* **`GET /api/sessions/{class_id}/resources`:** materials for one class date, shared with lecture siblings. Pinned items come first, then verified, then newest. Students must match the class and teachers must be assigned to it (`403` otherwise).
* **`POST /api/sessions/{class_id}/resources`** (`201`): body `{title (1 to 120), description? (max 500), resource_type, stored_file_id?, external_url?}`. A file or an `http(s)` URL is required. Students may post only `student_notes`, `study_guide`, and `link`, and may attach only files they uploaded (`422` or `403`). Teacher posts are verified automatically. `author_attended_session` is set from the author's `Present` attendance on the class's sibling sessions.
* **`PATCH /api/teacher/resources/{id}/verify`:** body `{is_teacher_verified, is_pinned?}`. Only a teacher who teaches the subject may call it (`403`). Teacher-authored items stay verified.
* **`DELETE /api/resources/{id}`:** allowed for the author or a subject teacher. **Response:** `{"id": "uuid", "file_removed": true}`.
* **`GET /api/subjects/{subject}/resources`:** the subject library, newest class first. Query: `resource_type`, `verified_only=true`, `search`. Open to teachers of the subject and to students with it in their schedule or electives (`403` otherwise).
* **Item fields:** `author_name`, `session_date`, `session_time`, `class_type`, `file` (`{file_id, filename, content_type, size_bytes, download_url}`), `external_url`, `can_manage`, and `can_verify`.
* **Lab tickets (feature 09):** when that feature lands, its file reference is added to `storage.is_file_referenced` and `main._can_view_file`.

### 13. Bonus Points & Activity Scores

* **`POST /api/teacher/bonus-points`** (teacher, `201`): body `{"class_id": "uuid", "student_id": "uuid", "points": 0.25, "reason": "optional, max 240"}`. `422` for zero or out-of-range points, or a removal without a reason. `403` when the teacher is not assigned to the class, or the student is not enrolled in it. `404` for an unknown student. Stores the entry on the canonical class id and pushes `bonus.awarded` to the student. **Response:** `{"entry": BonusPointLogItem, "session_bonus_points": 0.5, "subject_activity_total": 1.25}`.
* **`POST /api/teacher/bonus-points/{entry_id}/void`:** sets `is_voided`, so the entry leaves every total but stays in the ledger. Allowed for the awarding teacher or any teacher assigned to the class (`403` otherwise). Idempotent. Returns the same shape as the award.
* **`GET /api/teacher/bonus-points`:** the itemised ledger for the teacher's own classes, newest first. Query: `subject`, `class_id`, `class_type`, `student_id`. Voided entries stay listed with `is_voided: true`.
* **`GET /api/teacher/bonus-points/summary`:** semester totals per student and subject for the teacher's classes. Query: `subject`, `group`, `class_type`. Items: `{student_id, student_name, group, subject, total_points, breakdown_by_type}`. Voided entries are excluded.
* **`GET /api/student/activity-scores`** (student token): one item per enrolled subject, zeros included, alphabetical. The subjects come from the student's schedule, chosen electives, and any subject with points. Items: `{subject, bonus_total, breakdown_by_type, quiz_total, quiz_entries, lab_total, continuous_total, entries}`. `lab_total` is the sum of the student's lab final scores in that subject (feature 08). `quiz_total` and `quiz_entries` come from closed pop quizzes (§16), and `continuous_total = bonus_total + lab_total + quiz_total`. Only the student's own non-voided entries are listed.
* **`GET /api/teacher/roster/{class_id}`:** each row adds `session_bonus_points` (this class session) and `subject_activity_total` (the semester, for this subject).
* **`bonus.awarded` (`WS /ws/user`):** the payload is `{entry_id, class_session_id, subject, class_type, points, reason, session_bonus_points, subject_activity_total}`. A void is not pushed. The student sees it on the next refresh.

### 14. Lab Milestone Matrix

* **`GET /api/teacher/lab-matrix?subject=&group=&auto_init=true`** (teacher who teaches the subject, else `403`): the matrix for one subject and group scope. The first fetch creates **Lab 1..Lab 7** (`max_points` 10, due weeks 2, 4, …, 14, penalty 1 per week) unless `auto_init=false`. **Response:** `{subject, group_scope, current_teaching_week, milestones, rows: [{student_id, student_name, group, total_score, max_possible_score, grades_by_milestone}]}`. Rows cover students whose group matches the scope, plus anyone graded in that matrix.
* **`PUT /api/teacher/lab-matrix/milestones`:** body `{subject, group_scope, milestones: [{id?, title, max_points, due_week?, penalty_per_week, max_penalty?}]}`. An item with an `id` updates that milestone. An item without one adds a milestone. Order follows the list. A milestone left out is removed only when it has no grades (`409` otherwise). A `409` also blocks lowering `max_points` below an existing raw score. Changing `due_week`, `penalty_per_week`, or `max_penalty` recalculates the **auto** cells in the same transaction. Manual and waived cells keep their penalty. Raw scores and submitted weeks never change. **Response:** `{milestones, recalculated, skipped_manual, skipped_waived}`.
* **`PUT /api/teacher/lab-matrix/grade`:** body `{milestone_id, student_id, status?, raw_score?, submitted_week?, penalty_waived?, manual_penalty?, class_session_id?, feedback?}`. Any teacher of the subject may grade, including a student from another group. `422` when the raw score exceeds the milestone maximum. `submitted_week` defaults to the current teaching week when a raw score is given. Upserts the cell and returns `{grade, total_score}`.
* **`GET /api/student/lab-progress`** (student token): the student's milestones and grades, grouped by subject. Includes matrices where the student was graded in another group. Each subject has `{subject, completed_count, milestone_count, total_score, max_possible_score, milestones: [{milestone, grade}]}`.
* **Activity totals:** `GET /api/student/activity-scores` (§13) fills `lab_total` from these final scores and adds it to `continuous_total`.
* **Shared helper:** `record_milestone_grade` in `backend/lab_matrix.py` writes one cell and does not commit. Feature 09 (lab demo queue) calls it when a ticket is graded.

### 15. Visiting Labs & Lab Demo Queue

* **`GET /api/student/visiting-labs`** (student): labs of the student's subjects that run now (from 15 minutes before the start until the end) and belong to another group. **Response:** `[{class_id, subject, group, time, room, building_name, target_lat, target_lng, already_checked_in}]`. The student's own group's labs are excluded.
* **`POST /api/student/visiting-checkin`** (student, body `{class_id, user_lat, user_lng}`): all-or-nothing GPS check-in. Inside `radius_meters` it writes an `AttendanceRecord` with `status: "Present"` and `is_makeup_visit: true`. Outside it returns `403` with `{detail, distance_meters, radius_meters}` and writes nothing. `403` also when the subject is not on the student's timetable, `409` when the lab is cancelled, not running, or is the student's own group's lab.
* **Presence rule (`verify_student_present_in_session`):** joining needs `status: "Present"` and either a heartbeat within 120 seconds or a teacher override. Visiting records count only for that lab, and only when `allow_makeup_visit=True`. Home metrics pass `False`. Visitors re-check in every minute while the panel is open.
* **`GET /api/queue/{class_id}`** (the teacher assigned to the lab, or a student who is in it or has checked in there): `{class_id, current_grading, waiting, recent_done, avg_minutes_per_student, my_ticket}`. Each ticket has `queue_position` (1-based rank among waiting tickets), `estimated_wait_minutes`, `deferred_count`, `is_mine`, `is_makeup_visit`, and `attachment_download_url`. Students see their own name, note, and file. Other students' tickets show only position and status.
* **`POST /api/queue/{class_id}/join`** (student, `201`): body `{note (required, max 500), milestone_id?, attachment_file_id?}`. Needs the presence rule (`403`), a milestone of the same subject (`422`), an attachment the student uploaded (`403`), and no other active ticket (`409 "You are already in the queue"`). The ticket takes the next `position_order`. Returns the snapshot.
* **`DELETE /api/queue/tickets/{ticket_id}`** (ticket owner): leaves the queue. Only a `waiting` ticket can be cancelled (`409` otherwise). A student can rejoin later in the same lab.
* **`POST /api/teacher/queue/{class_id}/next`** (teacher assigned to the lab): optional body `{milestone_id?, status, raw_score?, submitted_week?, penalty_waived, manual_penalty?, feedback?}`. Completes the student being graded and, when a grade is sent, writes it through `record_milestone_grade` (`§14` rules, `422` above the maximum). Then it calls the earliest `waiting` ticket. Nothing skips a student automatically. A grade with nobody being graded is `409`.
* **`POST /api/teacher/queue/tickets/{ticket_id}/defer`** (teacher): "Cannot go now". Sends a `waiting` or `grading` ticket to the back (`position_order` = highest so far + 1, `deferred_count` + 1). Explicit teacher action only.
* **`POST /api/teacher/queue/tickets/{ticket_id}/complete`** (teacher): "Finish (no next)". Completes a ticket without calling the next student, optionally with a grade.
* **Positions:** `position_order` is unique per lab and never renumbered. A race on join is retried once, then answered with `409`.
* **Wait estimate:** the average of the last 20 grading durations (30 seconds to 45 minutes). It defaults to 5 minutes until there are two samples. The estimate is the remaining time on the current student plus the average for each ticket ahead.
* **Attachments:** a ticket's file downloads for the student who uploaded it and for the teacher of that lab, through `/api/files/{id}/download-token`.
* **Realtime:** `queue.updated` goes to the lab's session channel with `{grading_ticket_id, waiting_count}`. A student who was sent back also gets it on the user channel with `deferred_ticket_id`. `queue.called` goes to the called student's user channel with `{ticket_id, class_session_id, subject}`.

### 16. Live Polls & Pop Quizzes

* **`POST /api/teacher/polls`** (teacher assigned to the class, `201`): body `{class_id, mode: "poll" | "quiz", selection_mode, question (max 300), options: [{text (max 200), is_correct}] (2 to 8), is_anonymous, partial_credit, max_points, duration_seconds?}`. Quizzes are never anonymous. `duration_seconds` is 60, 120, or 300 from the picker, or any value from 15 seconds to 30 minutes. Omit it for a manual close. The poll is stored on the canonical class id. `403` when the teacher does not teach the class.
* **`POST /api/teacher/polls/{id}/extend`** (body `{add_seconds}`): adds time to an open poll. A poll closed within `REOPEN_WINDOW_SECONDS` (120 s) is reopened; after that it returns `409`. **`POST /api/teacher/polls/{id}/close`** closes it now. A timed poll also closes itself when its timer runs out.
* **`GET /api/sessions/{class_id}/polls`** (the teacher or a student who can see the class, else `403`): the class's polls, each a `PollItem` with options, `total_responses`, `results_visible`, and the viewer's own `my_response`.
* **What each viewer sees (`_poll_item`):** a `poll` shows live counts to everyone. A `quiz` hides its counts and correct answers from students until it closes. The teacher sees the live breakdown. A student's points stay `null` until the quiz closes. `results_visible` tells the client which view it has.
* **`POST /api/polls/{id}/respond`** (student, body `{option_ids}`): one answer per student (`409` on a second, or once the poll has closed). Single choice takes exactly one option. Multi choice takes one or more. `422` for an option from another poll. The presence rule from §15 applies (`403`). Anonymous polls store no `user_id`, so the teacher sees no names.
* **Scoring (`polls.score_quiz`):** single choice is all or nothing. Multi choice without partial credit is all or nothing. With partial credit the score is `max(0, (correct picked − wrong picked) / correct options) × max_points`, rounded to 2 decimals. `is_correct` means the picks match the correct set exactly.
* **`GET /api/teacher/polls/{id}/results`:** the poll plus one row per named response `{student_id, student_name, group, selected_option_ids, points_earned, is_correct, submitted_at}`. Anonymous polls have no rows. Closed quizzes feed the student's activity totals (`quiz_total` in §13). Open quizzes do not count.
* **Realtime:** `poll.opened` goes to the class session channel and to every checked-in student's user channel, with `{poll_id, class_session_id, subject, mode, question, expires_at, duration_seconds}`. `poll.tally` goes to the class channel after each answer, with `{poll_id, total_responses}`, plus `options` for polls only (quiz counts stay private). `poll.closed` goes to the class channel with `{poll_id, mode}`.

### 17. Anonymous Q&A Wall

* **Who may post and upvote:** a student checked in as `Present` (the presence rule from §15; visiting-lab check-ins do not count). The same rule gates both, so posting stops when the lesson ends and the heartbeat stops. Reading the wall needs to be assigned to the class (teacher) or to be in it or have an attendance record there (student).
* **`GET /api/sessions/{class_id}/qa`** (`?include_hidden=true` for teachers only): the wall, sorted pinned first, then unanswered, then most upvoted, then newest. Hidden questions are left out unless a teacher asks. `has_upvoted` is for the viewer only and never shows who else voted.
* **`POST /api/sessions/{class_id}/qa`** (student, `201`): body `{body}`, 3 to 500 characters after trimming. The question is stored on the canonical class id with its subject and no author. The author's own upvote is recorded, so the author cannot upvote the question again. `403` when not Present.
* **`POST /api/qa/{question_id}/upvote`** (student): toggles the upvote. The first press adds it and the next removes it, so each student counts once. `404` for a hidden question, `403` when not Present. The digest and the count change in one transaction. A concurrent duplicate from the same student is treated as already voted.
* **`PATCH /api/teacher/qa/{question_id}`** (teacher assigned to the class): any of `is_answered`, `teacher_reply` (`null` clears it, max 500), `is_pinned`, `is_hidden`. Only the keys sent change. There are no bonus-point controls and no link to any student. `403` for other teachers.
* **`GET /api/subjects/{subject}/qa-archive`** (any signed-in user, read-only): the visible questions of one subject, grouped by the day they were asked, newest day first: `[{session_date, questions}]`.
* **Anonymity and its limit:** no response or realtime payload contains an author. The server holds the signing key and the database, so it can link a digest to a student, as it can for any login. "Anonymous" here means "never shown".
* **Realtime:** `qa.created`, `qa.upvoted` (`{question_id, upvote_count}`), and `qa.updated` go to the class session channel. Payloads carry the anonymous fields only, never `has_upvoted`. Clients reload the wall on each event.

### 18. Elective Reviews & Peer Insights

* **Unlock paths (`resolve_elective_verification`):** a student may review an optional course only after it is verified. Three ways: a teacher verifies them (`POST /api/teacher/electives/verify`), a teacher-recorded completion already exists, or they have at least `ELECTIVE_REVIEW_MIN_ATTENDANCE` (default 7) regular `Present` records in that course on their list. The automatic verification is saved the first time it is earned.
* **`GET /api/electives/reviews`** (public, no login; `?subject=` optional): one entry per optional course with `review_count`, `avg_workload`, `avg_project_heaviness`, `avg_quality`, `recommend_percent`, `common_exam_formats`, and `reviews` (the newest ten, anonymous). No field identifies a user.
* **`GET /api/student/electives/eligible`** (student): one item per course the student lists or has completed, with `eligible`, `badge`, `present_count`, `required_count`, and `my_review`. `my_review` is the student's own review only.
* **`POST /api/student/electives/reviews`** (student, `200`): body `{subject, workload_rating, project_heaviness, quality_rating}` (each 1 to 5), `exam_format` (Written, Oral, Project, Continuous, or Mixed), `would_recommend`, and optional `comment` (max 800) and `reviewer_year_code` (max 10). It creates the one review or edits it. `404` when the subject is not an optional course, `403` until the course is verified.
* **`POST /api/teacher/electives/verify`** (teacher, `200`): body `{student_id, subject, academic_year_label?}`. The teacher must teach that optional course (`403` otherwise). The verification is saved as `teacher`, and it updates the badge on any existing review of that course.
* **Anonymity:** public responses are built from aggregates and review fields only. `user_id` stays in the database for ownership and uniqueness.

### 19. Exam & Retake Session Tracker

* **Publishing (`POST /api/teacher/exams`, `201`):** body `{subject, exam_type, target_scope, start_time, end_time, primary_room, seat_splits: [{label, room}] (max 20), seat_split_note?}`. The teacher must teach the subject (`403` otherwise). `end_time` must be after `start_time` (`422`). `primary_room` and every split room must be a known, non-excluded `Classroom` (`422`), and `building_name` comes from that room.
* **Editing and deleting:** `PUT /api/teacher/exams/{id}` and `DELETE /api/teacher/exams/{id}` are owner-only (`403` for another teacher, `404` when missing). `GET /api/teacher/exams` lists the exams the teacher created or any exam for a subject they teach, sorted by start time.
* **Scopes:** `optional`, `retake_pool`, a group (`933/1`), a base group (`933`), a range (`931-932`), or a year code (`IE3`).
* **Seat splits:** each label is a comma-separated list of tokens. A parenthesised note such as `(A-M)` is display only. For each student the most specific token wins: exact group, then base group, then range, then year code. `resolved_room_for_me` is `null` when no split names the student.
* **Student view (`GET /api/student/exams`):** returns `{exams, pinned_retake_subjects}`. Only exams that have not ended appear. An exam shows when its scope matches the student's group, when it is an `optional` exam for one of their optionals, or when it is a `Retake` (or `retake_pool`) exam for a subject they pinned. Each item carries `resolved_room_for_me`, `is_pinned_retake`, and `seconds_until_start`.
* **Retake pins:** `GET /api/exams/subjects` returns the subjects from the timetable and from exams, which feeds the search. `POST /api/student/retakes/pin` (`{subject}`, `404` for an unknown subject) and `DELETE /api/student/retakes/pin/{subject}` add and remove a `StudentPinnedRetake`. Pinning changes no group, so the retake shows up without any change to the student's own group.
* **Heartbeat isolation:** exams never trigger the GPS heartbeat or `POST /api/student/checkin`. Exam rows are never read by the presence rule and never write an `AttendanceRecord`. The frontend keeps exam data out of `useAttendanceHeartbeat`, and the exam code does not import the check-in or geolocation services.
* **Student UI ("Exams & retakes" card):** filter pills (All, Exams & Colocvii, Pinned Retakes), a "Next exam in N days" pill for exams within 14 days, and a "Manage pinned retakes" drawer with search. Each exam card has a live countdown (for example `3d 04h 12m`), a "Your room" highlight, and an expandable seat-split table.
* **Teacher UI ("Exams & retakes" card):** create, edit, and delete exams. A seat split builder adds and removes rows, and room choices come from `GET /api/rooms/all`.

### 20. Office Hours Booking (Consultații)

* **Publishing (`POST /api/teacher/office-hours/rules`, teacher, `201`):** body `{day_of_week, start_time_local, end_time_local, location_type, room?, meeting_url?, notes?}`. The block must be at least 15 minutes long. An in-person block needs a known, non-excluded room (`422` otherwise). An online block needs an `https://` or `http://` meeting link. `GET /api/teacher/office-hours/rules` lists the teacher's blocks.
* **Pausing (`DELETE /api/teacher/office-hours/rules/{id}`, owner only):** sets `is_active = false`. The block leaves the directory and stops offering slots. Consultations already booked in it stay.
* **Directory and slots:** `GET /api/office-hours/teachers` (any signed-in user) lists teachers with an active block. `GET /api/office-hours/teachers/{teacher_id}/slots?days=14` (1 to 30) returns the upcoming 15-minute slots, each with `is_booked` and `booked_by_me`. A slot never says who booked it. Slots are generated on read and never stored.
* **Campus time:** the slot grid follows `CAMPUS_TIMEZONE` (default `Europe/Bucharest`). A local time skipped by the spring-forward change gets no slot, and an ambiguous fall-back time takes its first occurrence.
* **Booking (`POST /api/office-hours/bookings`, student, `201`):** body `{rule_id, slot_start, agenda_note}`. Any student may book with any teacher who has an active block, which supports thesis advising outside a student's classes. `slot_start` must be a real slot of that block and still in the future (`422` otherwise). The agenda is trimmed to 5 to 400 characters. A slot already taken gets `409 Slot already booked`. A student who already has a consultation at that time gets `409 You already have a consultation at this time`.
* **My consultations (`GET /api/office-hours/my-bookings`):** for teachers and students alike, the upcoming confirmed consultations plus cancellations from the last 14 days.
* **Cancelling (`POST /api/office-hours/bookings/{id}/cancel`, either participant):** body `{reason?}` (at most 280 characters). It works until the slot starts, and the slot is free again at once. Cancelling twice gets `409`.
* **Invites (`GET /api/office-hours/bookings/{id}/invite.ics`):** one RFC 5545 event with `METHOD:REQUEST`, UTC `DTSTART` and `DTEND`, `LOCATION`, a `DESCRIPTION` holding the agenda, and `STATUS:CONFIRMED` or `CANCELLED`. Only the two participants can download it. Auth is a Bearer header, or a 5-minute `?dl=` link from `POST /api/office-hours/bookings/{id}/invite-token`. A login UUID in the query is rejected.
* **Realtime:** every booking and cancellation sends `office_hours.updated` to the user channel (`/ws/user`) of both participants, with `{booking_id, status, cancelled_by, slot_start}`. The student panel shows a browser notification when a teacher cancels, and the teacher panel shows one when a student cancels.
* **Heartbeat isolation:** office hours never feed the attendance heartbeat, check-in, or `AttendanceRecord`s, the same rule as exams (§19).
* **Student UI ("Office hours" card):** a teacher directory with search, 15-minute slot chips grouped by day (booked slots are greyed out), an agenda box, and "My upcoming consultations" with **Download Invite (.ics)** and **Cancel**.
* **Teacher UI ("Office hours" card):** a publishing form (day, times, room or meeting link, notes), the weekly blocks with **Pause block**, and the booked consultations with **Download .ics** and **Cancel with reason**.

### 21. Live Calendar Subscription (`.ics` Feed)

* **Token (`GET /api/calendar/token`, any signed-in user):** returns `{calendar_token, feed_url, webcal_url}`. The token is created on first use with `secrets.token_urlsafe(32)` and stored in `User.calendar_token`, separate from the login UUID, so a shared URL never grants API access. `feed_url` is `{base}/api/calendar/{token}.ics`, where the base is `PUBLIC_API_BASE_URL` when set and the request's base URL otherwise. `webcal_url` is the same address with `webcal://`, which opens the calendar app's subscribe prompt.
* **Regenerate (`POST /api/calendar/token/rotate`):** replaces the token. The old feed URL returns `404` at once.
* **Feed (`GET /api/calendar/{token}.ics`, no auth header):** `text/calendar; charset=utf-8` with CRLF line endings, lines folded at 75 characters, and text escaped per RFC 5545. An unknown token gets `404`. The feed is built on every request and nothing is stored, so a deleted broadcast reverts on the next poll. The calendar declares `REFRESH-INTERVAL` and `X-PUBLISHED-TTL` of one hour. The response is served inline as `unitrack-schedule.ics` with `Cache-Control: no-cache, max-age=300`.
* **Window:** from 14 days ago to 180 days ahead.
* **Student feed:** the same classes as `GET /api/student/schedule`, including chosen electives. Visiting labs are not included. Room moves change `LOCATION`. A delay shifts `DTSTART` and `DTEND` together and adds `[Delayed +Nm]`. A cancelled class has `STATUS:CANCELLED` and `[CANCELLED]` in its title. The Teams code and channel link go in the description. Exams come in when they match the student's group, a chosen optional, or a pinned retake, with `-P1D` and `-PT2H` alarms. Confirmed office hours get a `-PT15M` alarm, and cancelled ones show for 14 days.
* **Teacher feed:** the classes the teacher is assigned to. Sibling rows of one lecture merge into a single event labelled with its groups. The feed also has the exams the teacher published or teaches, and their office-hour consultations.
* **Stable identity:** UIDs are `class-{canonical id}@unitrack.local`, `exam-{id}@unitrack.local`, and `officehour-{id}@unitrack.local`. A class's `SEQUENCE` counts its schedule overrides, and a cancelled consultation has `SEQUENCE:1`, so calendar apps update events rather than duplicate them.
* **Known limit:** exams have no revision counter, so their `SEQUENCE` stays `0`. An app that uses `SEQUENCE` to spot updates may not show an edited exam until it re-reads the whole feed.
* **Frontend ("Calendar sync" card):** on both dashboards. It shows the copyable feed URL, a **Subscribe via calendar app (webcal://)** link, **Download .ics snapshot**, and **Regenerate Link (Revoke Old)**, which asks for confirmation first.

## Student Dashboard Flow

* **Configuration & Auth (`StudentConfigForm`):** Requires the student's UUID token (stored in `localStorage` under `unitrack.auth.token` on save; the teacher view keeps its own ID under `unitrack.auth.teacher.token`, so the two views never overwrite each other), a valid 3- or 4-digit UBB base group (`isValidBaseGroup`), and a semi-group (`1` or `2`). Optional courses are fetched from `GET /api/student/optionals?group=...` once a valid base group is entered. With no saved session (first visit, or after any logout) the app first shows a role chooser (`RoleChooser`): "I am a student" opens Student Setup, and "I am a teacher" opens the teacher login at `/teacher`.
* **Schedule Display (`ScheduleList`):** Fetches a 7-day rolling window via `GET /api/student/schedule?date=<YYYY-MM-DD>&days=7`, renders today's classes with inline classroom codes (`Room DC508 · ...`) and mapped `class_type` tags (`Curs`→`Lecture`, `Laborator`→`Lab`, `Seminar`→`Seminar`), and reflects backend `Present` (green) and `Left Early` (red) statuses. When a Teams channel resolves for the class, the card shows an MS Teams badge with a **Copy Code** button and an **Open Channel** link (`TeamsChannelBadge`).
* **Map & Heartbeat (`DashboardPage`, `useAttendanceHeartbeat`, `MapView`):** Polls GPS only while a class window is active (immediate check-in + 60-second cadence), sends `POST /api/student/checkin`, and shares each successful GPS fix along with the active/next class's target coordinates with `MapView`. Missing credentials and HTTP/request errors remain visible as alerts.
* **Teacher Teams Panel (`TeacherPage`, `TeacherTeamsPanel`):** Below the roster, the teacher picks a scope for the selected class's subject (all classes, this class type, or this group when the class is not a lecture) and saves a join code and/or link via `PUT /api/teacher/teams`. An existing channel for that scope prefills the form; **Remove** calls `DELETE /api/teacher/teams/{channel_id}`. Saving reloads the class list so the student-facing badge updates.
* **Teacher Broadcast Panel (`TeacherBroadcastPanel`):** Above the Teams panel. The teacher picks **Notice**, **Room change**, **Delayed start**, or **Cancel class**, writes a message, and sends it through `POST /api/teacher/broadcasts`. The schedule-change checkbox is opt-in: unchecked, only the message goes out. Checked, the room picker (`GET /api/rooms/all`), the delay (1 to 240 minutes), or the cancellation applies to the schedule. The list shows the class's active broadcasts with **Delete**. Deleting restores the timetable when no other override remains.
* **Materials & library (`ClassDetailDrawer`, `ResourceLibraryPanel`):** The **Materials** button on the selected class opens the same drawer. For subjects they teach, teachers can **Verify**/**Unverify** and **Pin** student notes, and **Delete** any item they manage. The library covers every subject in their classes.
* **Free Classrooms (`FreeClassroomFinder`):** Shown below the map on the student dashboard and below the teacher's Teams panel. Pills filter by building (only buildings with rooms present), a toggle adds rooms freeing within 15 minutes, and "Nearest to me" takes a one-shot GPS fix (`getCurrentPosition`) for the distance sort. The list refreshes every 60 seconds from `GET /api/rooms/free`.
* **Commutes Today (`CommuteAlertCard`):** Lists today's cross-building legs from `GET /api/student/commutes`, refreshed every 60 seconds. Each leg shows its route, travel estimate, and leave-by time, plus a "Tight gap" pill when the connection is short. Five minutes before leave-by the card shows "Get ready to leave in N min". From leave-by until the next class starts it shows "Leave now for {subject} in {room}!" with an **Open in Maps** link. A leg disappears once its next class starts.
* **Browser notifications (`NotificationPermissionBar`, `notificationService`):** While the browser permission is `default`, a bar offers **Enable notifications**. With permission granted, the heads-up and leave-now moments also raise a native notification. Each alert fires at most once per leg per campus day (claims are stored in `sessionStorage` under `unitrack.notifications.sent`). Without permission, or where the Notifications API is unavailable, only the in-app card is shown.
* **Faculty News (`FacultyNewsFeed`):** A card below Free Classrooms, also shown on the teacher page. Category and language chips filter the list from `GET /api/news`. The card shows an unread badge and a dot on unread items, with **Mark all read** and **Refresh** (`POST /api/news/refresh`). Opening a link marks that item read. The list reloads every 5 minutes.
* **New-announcement alerts (`useNewsNotifications`):** Every 5 minutes and on window focus, the app fetches the 10 newest announcements and compares them with `localStorage["unitrack.news.last_seen_id"]`. The first visit only sets that baseline. After that, new items show an in-app toast (`ToastBanner`). With permission granted, up to 3 browser notifications are also sent, tagged `news-{id}`.
* **Teacher broadcasts (`useWebSocket`, `BroadcastFeed`, `ScheduleList`):** The dashboard keeps one socket open to `/ws/user`. A `broadcast.created` event shows a toast and a browser notification, then the schedule and the 7-day announcement list refetch. A `broadcast.deleted` event refetches only. Schedule cards show **Moved to {room}**, **Delayed +N min**, or **Cancelled** badges. Start and end times use the effective (delayed) values, so Waiting and Tracking phases follow the delay. Cancelled classes are left out of the attendance heartbeat, the map, and the "current class" logic. The **Teacher announcements** card lists the broadcasts.
* **Class materials (`ClassDetailDrawer`):** Each schedule card has a **Materials** button that opens a side drawer for that class date. It lists the attachments and notes, with the badges **Official material**, **✓ Teacher-verified**, **● Attended session**, and **Pinned**. A form adds a file, a link, or both. Files open through a download grant. Escape or a click on the backdrop closes the drawer.
* **Resource library (`ResourceLibraryPanel`):** Subject picker (from the student's schedule), type filter, search, and a "verified only" toggle. Items are grouped by class date, newest first.
* **Subject Activity & Scores (`StudentActivityScores`):** A card per enrolled subject with the total (`continuous_total`, in pts), pills for lecture, seminar, lab, and quiz points (non-zero only), and a collapsible activity log (date, class type, signed points, instructor, note). A `bonus.awarded` event shows a toast such as "+0.25 pts in Baze de date!" and reloads the cards.
* **Roster quick awards (`StudentRoster`, `BonusPointPopover`):** On the teacher page each student row has an **Activity** cell (`1.25 pts (+0.25 today)`) and three one-tap pills (**+0.25**, **+0.5**, **+1.0**) that award immediately. **+ Custom / −** opens a panel with a free number (step 0.25, ±100) and a note. A note is required when removing points. The panel also lists this class's entries for the student, with **Void** on each.
* **Subject totals (`TeacherActivitySummary`):** Below the teacher's Teams panel. Pick a subject and a class type to see each student's semester total and breakdown, then **Export CSV**. Voided entries are not counted.
* **Lab milestones (`LabMatrixGrid`, `LabGradeEditor`, `LabMilestoneEditor`):** Below the subject totals, one panel per subject and group the teacher teaches. The grid is a spreadsheet with a sticky student column, one column per milestone (due week and maximum shown), and a total. Each cell reads like `8/10 (-2 late)`, `10/10 (waived)`, or `Not graded`. Clicking a cell opens the grade editor: status, raw score, submitted week (prefilled with the current teaching week), a waiver checkbox, a manual penalty, and feedback. A live preview shows "2 weeks late -> -2 pts" before saving. **Configure milestones** adds, renames, reorders, and removes labs, and edits due weeks, penalty per week, and the cap. Saving reports how many automatic penalties were recalculated.
* **Lab progress (`StudentLabProgress`):** On the student dashboard, under Subject Activity & Scores. One card per subject shows completed labs, a progress bar, the total in points, and a chip per milestone with its grade, late penalty or **waived** tag, and instructor feedback.
* **Lab demo queue (`StudentLabQueuePanel`):** A dashboard card. It lists labs running now from the timetable and visiting labs of other groups (**Check in at this lab** for a visit). Joining needs a required note, and optionally a milestone and a screenshot or archive. Your position and estimated wait update live. A `queue.called` event shows a toast and a browser notification, "Your turn!". A `queue.updated` event that sends you back shows a toast too.
* **Lab demo queue (`TeacherLabQueuePanel`):** Under the roster of a selected lab. The student being graded is at the top, with name, group, a visitor tag, note, and attachment. The grade form writes to the lab matrix. **Complete & call next** finishes the student and calls the next one. **Finish (no next)** finishes without calling. **Cannot go now → send to back** moves the student to the end of the queue. The waiting list shows files and sent-back counts.
* **Roster visitor badge:** `Visitor` marks a student who checked in through a visiting lab from another group.
* **Live poll or quiz (`TeacherPollPanel`):** Under the roster of the selected class. The smart default is a poll for a lecture (`Curs`) and a graded quiz for everything else. The teacher can switch the mode, then sets the question, options, correct answers, single or multi choice, timer, and points. The live card shows the countdown, a histogram, **+30s** (timed polls only), and **Close now**. Closed quizzes list each student's score under **Scores**.
* **Live poll or quiz (`StudentPollPanel`):** A dashboard card for the class running now. It shows the open poll or quiz with a countdown and a **Submit answer** button. A `poll.opened` event shows a toast and a browser notification, "Poll is open" or "Pop quiz is open". Once a quiz closes, the card shows the score with a Correct or Not quite tag, and the histogram when results are visible.
* **Anonymous Q&A (`QAWallPanel`, student):** A dashboard card for the class running now. The composer always shows "100% Anonymous. Your name is never saved or shown to peers or instructors." It is disabled with a "Check in to class to ask or upvote" note unless the class shows Present. The ▲ pills are upvotes and highlight once you have voted. **Past questions** opens the subject archive, grouped by day.
* **Anonymous Q&A (`QAWallPanel`, teacher):** Under the poll panel of the selected class. Each question has **Mark answered**, **Pin**, **Write reply**, and **Hide / Remove**. **Show hidden questions** reveals moderated items. No author is shown, and there is no bonus-point control.
* **Elective reviews in the config form (`StudentConfigForm`, `ElectiveInsight`):** under each optional course, a one-line summary loads before login, for example `★ 4.4/5 · Workload 3/5 · Project 4.5/5 · Project exam · 50% recommend (2 reviews)`. **Read reviews** shows the newest anonymous reviews with their badges, **Attendance-Verified** or **Teacher-Verified**.
* **Elective reviews (`ElectiveReviewsPanel`):** a dashboard card. Each listed course shows its badge, or its progress ("1/7 regular classes attended…") while it is locked. A verified course has **Write review** or **Edit review**, with 1 to 5 rating pills, the exam format, a recommend box, and an optional comment up to 800 characters.
* **Verify completed elective (`ElectiveVerifyPanel`):** a teacher of an optional course sees it under the selected class. Pick a student from the roster and verify them, which unlocks their review at once.

## UI/UX & Thematic Guidelines
All frontend components must strictly adhere to a unified "Clean Light Blue" design system. Do not invent custom color palettes, CSS frameworks, or dark mode overrides. Styles live in co-located `.css` files that use these tokens; Tailwind is not used. Keep the interface consistent across student and teacher flows. Every browser notification is paired with an in-app `ToastBanner`, so alerts stay visible when permission is denied. v2 adds WebSockets, browser notifications, local file uploads, and interactive in-class tools.

*   **Global Theme:** Strictly Light Mode. Do not write or generate `dark:` class variants.
*   **Color Palette:**
    *   **App Background:** Off-white with a subtle cool tint (`#F8FAFC`).
    *   **Primary Accent:** Vibrant sky blue for primary actions, active states, and headers (`#0EA5E9`). Hover states should be slightly darker.
    *   **Text:** Dark slate for primary readability (`#0f172a`); medium slate for secondary labels (`#475569`).
*   **Cards & Layout:** 
    *   Wrap schedules, the Leaflet map, and the roster table in crisp white containers with subtle shadows, rounded corners, and a thin light border.
    *   Keep the padding inside all cards consistent.
*   **Buttons & Inputs:**
    *   **Primary Buttons:** Solid sky blue, white text, medium font weight, rounded corners.
    *   **Form Inputs (Config Modal):** White background, light gray borders, with a sky blue focus ring (`#cbd5e1`), with a sky blue focus ring.
*   **Typography:** Use a standard, modern sans-serif stack (e.g., Inter, Roboto, or system-ui). 
*   **Status Badges:** Use specific colors for attendance states to contrast against the blue theme:
    *   Present / Tracking Active: green text on a pale green background
    *   Pending / Waiting: slate text on a pale slate background
    *   Left Early / Warning Banner: rose text on a pale rose background

## AI Development Directives

1. **Parallel Execution:** Frontend components MUST be built using mock JSON objects based on the API Contracts above before wiring up the real HTTP fetches.
2. **No Extraneous Features:** Do not write code for GPS spoofing prevention or advanced caching. Background location is allowed only in the native student app (`mobile/`), through the Transistorsoft plugin, and only while a class window is active (`frontend/src/services/backgroundAttendance.ts`). Teacher views stay web-only. Follow the MVP scope exactly.
3. **Automated Heartbeat Logic (Critical):** There are NO "Check In" or "Start Class" buttons on the student UI. The frontend must automatically check the current device time against the schedule and send the geolocation heartbeat at a fixed 60-second cadence when a student is currently in an active class window.
4. **UX Constraints:** The student UI MUST include a permanent, highly visible warning advising them NOT to lock their screen or close the tab while the class is active.
5. **Exams Stay Out of Attendance (feature 13):** Exam and retake data never feeds the heartbeat, check-in, or `AttendanceRecord`s. Do not add exam checks to `useAttendanceHeartbeat`, to the attendance schedule, or to the presence rule.
6. **Calendar Token Secrecy (feature 15):** `User.calendar_token` is a secret that only its owner may see, through `GET /api/calendar/token`. Never put the login UUID in a feed URL, never log the token, and never return it to anyone else.
