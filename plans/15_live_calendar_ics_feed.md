# Feature 15 Plan: Live Calendar Subscription (`.ics` Feed)

- **Branch Name:** `feat/v2-ics-feed` (from `v2` after merging `#14`)
- **Depends On:** `#05` Broadcasts (`SessionBroadcast` room/delay/cancel overrides), `#13` Exams & Retakes (`ExamSession` + `StudentPinnedRetake`), `#14` Office Hours (`OfficeHourBooking`), `User` model
- **Consumed By:** Terminal v2 integration feature bringing all scheduled events into Google Calendar, Apple Calendar, and Outlook
- **README Sections to Update:** Data Models (`User.calendar_token`), API Contracts (`/api/calendar/token`, `/api/calendar/token/rotate`, `/api/calendar/{feed_token}.ics`), Env Vars (`PUBLIC_API_BASE_URL` optional override for copyable `webcal://` / `https://` feed URL)

---

## 1. Goal & Behavior Summary
Generate a **unique, revocable, unguessable `.ics` subscription URL** per student AND per teacher (`/api/calendar/{calendar_token}.ics`) using a dedicated `User.calendar_token` (completely separate from their API auth UUID so sharing a calendar URL never exposes Bearer auth!). External calendar apps poll this feed without auth headers to auto-sync:
- **Student Feed:** Regular `ClassSession`s (strictly matching subgroup, chosen optionals, odd/even week parity — **omitting visiting/makeup labs and no formal lab swaps**), `SessionBroadcast` room moves / start delays / cancellations (`#05`), matching `ExamSession`s + `StudentPinnedRetake`s (`#13`), and confirmed `OfficeHourBooking`s (`#14`).
- **Teacher Feed:** Assigned `ClassSession`s (consolidated `Curs` entries labeled by `IE2`/`IE3` + labs/seminars), `SessionBroadcast` overrides (`#05`), created/taught `ExamSession`s (`#13`), and confirmed `OfficeHourBooking`s (`#14`).

---

## 2. Database Change (`backend/models.py`)

Extend `User` with a nullable-on-migrate, auto-populated unique token column:
- `calendar_token = Column(String, nullable=True, unique=True, index=True)`
- Add lightweight helper `get_or_create_calendar_token(db: Session, user: User) -> str`: if `user.calendar_token` is `None`, generate `secrets.token_urlsafe(32)`, persist on `user`, commit, and return it. *(Also gracefully run `ALTER TABLE users ADD COLUMN calendar_token TEXT` if upgrading an existing SQLite `unitrack.db` file during startup or document DB refresh/migration helper!)*
  - **Important SQLite Migration Guard:** Since `Base.metadata.create_all` does NOT add new columns to existing `users` or `attendance_records` tables in an existing `unitrack.db`, include a small idempotent `ensure_v2_schema_columns(engine)` helper in `database.py` (or `main.py` startup) checking `PRAGMA table_info(...)` for `users.calendar_token` and `attendance_records.is_makeup_visit` (`#09`) when running against SQLite!

---

## 3. RFC 5545 iCalendar Builder (`backend/calendar_feed.py`)

Implement a clean, zero-dependency, strictly RFC 5545-compliant iCalendar serializer (proper `\r\n` CRLF line endings, 75-octet line folding if needed, proper escaping of `\,` `\;` `\\` `\n` in text fields):

1. **Calendar Header:**
   ```text
   BEGIN:VCALENDAR
   VERSION:2.0
   PRODID:-//UniTrack//UBB CS Schedule Feed//EN
   CALSCALE:GREGORIAN
   METHOD:PUBLISH
   X-WR-CALNAME:UniTrack Schedule ({user.name})
   X-WR-TIMEZONE:Europe/Bucharest
   REFRESH-INTERVAL;VALUE=DURATION:PT1H
   X-PUBLISHED-TTL:PT1H
   ```
2. **Event Generators (with stable deterministic `UID`s so calendar clients update instead of duplicating events!):**
   - All VEVENTs: `SEQUENCE` = the number of non-deleted overrides on that item, so clients accept updates. `LAST-MODIFIED` = the newest change. `DTSTAMP` = generation time. `UID`s use canonical session IDs (00 §3.7), so `Curs` siblings produce one event.
   - **Class Sessions (`UID: class-{session.id}@unitrack.local`):**
     - Check latest `SessionBroadcast` (`apply_schedule_override=True`) for `session.id` (`#05`):
       - If `is_cancelled`: set `STATUS:CANCELLED` and `SUMMARY:[CANCELLED] {subject}`. *(Setting `STATUS:CANCELLED` lets Google/Apple Calendar strike through or remove an already-synced class.)*
       - If `delayed_start` (`delay_minutes > 0`): set `DTSTART = effective_start_time` and `DTEND = effective_end_time` (both shifted by `delay_minutes`, so the block keeps its length; rule in 05 §4.3), and append `[Delayed +{delay}m]` & the broadcast note to `DESCRIPTION`.
       - If `room_change`: use mutated `room` + `building_name` in `LOCATION`, mention move in `DESCRIPTION`.
     - `LOCATION`: `{room} - {building_name}` (plus `Teams: {team_code}` / `{channel_url}` from `#01` in `DESCRIPTION`!).
     - `CATEGORIES`: `ClassSession.class_type` (`Curs`/`Laborator`/`Seminar`).
   - **Exams & Retakes (`UID: exam-{exam.id}@unitrack.local`):**
     - `SUMMARY`: `[{exam.exam_type}] {exam.subject}`
     - `LOCATION`: `{resolved_room_for_me or primary_room} - {building_name}`
     - `DESCRIPTION`: Seat split table + note.
     - Add two `VALARM` reminders: `-P1D` (24h before) and `-PT2H` (2h before).
   - **Office Hours Bookings (`UID: officehour-{booking.id}@unitrack.local`):**
     - Confirmed upcoming/recent bookings (`status == "confirmed"` -> `STATUS:CONFIRMED`; recently cancelled -> `STATUS:CANCELLED` so client clears it!).
     - `SUMMARY`: `Office Hours: {counterpart_name}`
     - `LOCATION`: `location_detail` (Room or MS Teams URL)
     - `DESCRIPTION`: `Agenda: {booking.agenda_note}`
     - `VALARM`: `-PT15M` reminder.
3. **Deduplication on Consolidated Student/Teacher Events:**
   - For teacher feed: collapse sibling `Curs` rows into 1 VEVENT per `(subject, start_time, end_time, room)` labeled with `IE3`, using `get_sibling_session_ids()` (00 §3.7).

---

## 4. REST Endpoints (`backend/main.py` & `backend/schemas.py`)

- **`GET /api/calendar/token`** (`Depends(get_current_user_id)`):
  - Calls `get_or_create_calendar_token(db, user)`.
  - Builds full subscription URLs (`https_url` using `PUBLIC_API_BASE_URL` or `str(request.base_url).rstrip("/")` + `/api/calendar/{token}.ics`, plus `webcal_url` replacing `http(s)://` with `webcal://`).
  - Returns `{ calendar_token, feed_url, webcal_url }`.
- **`POST /api/calendar/token/rotate`** (`Depends(get_current_user_id)`):
  - Generates new `secrets.token_urlsafe(32)`, invalidating any previously leaked subscription URL immediately, returns updated `{ calendar_token, feed_url, webcal_url }`.
- **`GET /api/calendar/{feed_token}.ics`** *(NO `Authorization` header required — authenticated exclusively by secret unguessable `feed_token`!)*:
  - Looks up `User` by `User.calendar_token == feed_token`. If not found -> `404 Not Found`.
  - Triggers `ensure_year_code_loaded` cleanly if student has `group` configured.
  - Builds `.ics` spanning semester / rolling window (`past 14 days` through `end of semester + 90 days` for exams). The feed is computed per request from effective values, with no cached `.ics`, so a deleted broadcast (05) reverts on the next calendar poll.
  - Returns `Response(content=ics_payload, media_type="text/calendar; charset=utf-8", headers={"Content-Disposition": 'inline; filename="unitrack-schedule.ics"', "Cache-Control": "no-cache, max-age=300"})`.

---

## 5. Frontend Implementation

- **Types & Services:** `frontend/src/types/calendarFeed.ts`, `frontend/src/services/calendarFeedService.ts`.
- **Shared Subscription Widget (`frontend/src/components/CalendarSubscriptionCard.tsx` + `.css`):**
  - Mounted in **both** Student `DashboardPage.tsx` (`Advising & Sync` tab) and Teacher `TeacherPage.tsx` (`Planning & Calendar` tab).
  - Shows:
    - Security note explaining the feed URL uses a dedicated private subscription token (not their login UUID).
    - Read-only masked/copyable feed URL input + **`Copy Feed URL`** button + **`Subscribe via Calendar App (webcal://)`** link + **`Download .ics Snapshot`** button.
    - **`Regenerate Link (Revoke Old)`** danger/secondary action button with confirmation prompt (`"Old calendar subscriptions will stop syncing"`).
    - Summary checklist of what's synced (`Classes & Electives`, `Room Moves & Cancellations`, `Exams & Pinned Retakes`, `Confirmed Office Hours`).

---

## 6. Testing & Verification
- **Backend (`backend/test_ics_feed_api.py`):**
  1. `GET /api/calendar/token` creates distinct token != `user.id`; `POST /api/calendar/token/rotate` invalidates old `.ics` URL (`404`) and enables new URL (`200`).
  2. Student `.ics` output (`text/calendar`, CRLF `\r\n`, `BEGIN:VCALENDAR` / `END:VCALENDAR`):
     - Includes regular matching `ClassSession`s + `Teams` description.
     - Excludes unselected optionals and **strictly excludes `is_makeup_visit=True` visiting labs**.
     - Applies `#05` `SessionBroadcast` room change, delay shift (both `DTSTART` and `DTEND` move, 05 §4.3), and `STATUS:CANCELLED`.
     - Includes `#13` Exams + Pinned Retakes (`VALARM`) and `#14` Confirmed Office Hours.
  3. Teacher `.ics` output consolidates multi-group `Curs` rows into single VEVENTs (`IE3`) and includes created exams & booked consultations.
  4. RFC 5545 escaping test (commas, semicolons, newlines inside broadcast messages/agenda notes properly escaped as `\,`, `\;`, `\n`).
- **Frontend (`frontend/tests/calendarFeed.test.mjs`):** Service token fetch/rotate calls, SSR render of copyable URL + rotate warning.
- **Final v2 Integration Check:**
  - Update `README.md` completely (confirming all 15 features documented cleanly, no stale Tailwind or Turda coordinate references).
  - Run full backend suite (`python -m unittest discover -s backend`) + full frontend suite (`npm --prefix frontend test -- --run`) + `npm --prefix frontend run build` + `npm --prefix frontend run lint`.
  - Merge `feat/v2-ics-feed` into `v2`.
